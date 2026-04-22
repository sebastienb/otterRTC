import { createServer, type Socket } from "node:net";
import { nowIso } from "../shared/ids.js";
import type { StoredMessage } from "../shared/protocol.js";
import { RelaySocket } from "../shared/relay-socket.js";
import type { BridgePaths } from "./paths.js";
import type {
  BridgeConfig,
  BridgeControlCommand,
  BridgeControlResponse,
  BridgeInboxRecord,
  BridgeState,
  BridgeStatusPayload,
} from "./protocol.js";
import {
  appendInboxRecord,
  defaultBridgeState,
  readBridgeState,
  writeBridgeState,
} from "./storage.js";

const RECENT_MESSAGE_IDS_LIMIT = 500;

export class BridgeDaemon {
  private readonly state: BridgeState;
  private controlServer = createServer();
  private relay?: RelaySocket;
  private reconnectTimer?: NodeJS.Timeout;
  private stopping = false;
  private serverListening = false;

  constructor(
    private readonly paths: BridgePaths,
    private readonly config: BridgeConfig,
  ) {
    this.state = readBridgeState(paths) ?? defaultBridgeState();
  }

  async start(): Promise<void> {
    this.state.pid = process.pid;
    this.state.startedAt = this.state.startedAt ?? nowIso();
    this.state.updatedAt = nowIso();
    this.state.state = "starting";
    writeBridgeState(this.paths, this.state);

    await this.startControlServer();
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }

    this.relay?.close("Bridge stopping");
    this.relay = undefined;

    if (this.serverListening) {
      await new Promise<void>((resolve, reject) => {
        this.controlServer.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      this.serverListening = false;
    }

    this.state.state = "stopped";
    this.state.controlPort = null;
    this.state.disconnectedAt = nowIso();
    this.state.updatedAt = nowIso();
    writeBridgeState(this.paths, this.state);
  }

  private async startControlServer(): Promise<void> {
    this.controlServer.on("connection", (socket) => {
      this.handleControlConnection(socket);
    });

    await new Promise<void>((resolve) => {
      this.controlServer.listen(0, "127.0.0.1", resolve);
    });

    this.serverListening = true;
    const address = this.controlServer.address();
    if (!address || typeof address === "string") {
      throw new Error("Unable to determine bridge control port.");
    }

    this.state.controlPort = address.port;
    this.state.updatedAt = nowIso();
    writeBridgeState(this.paths, this.state);
  }

  private handleControlConnection(socket: Socket): void {
    let buffer = "";

    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }

      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);

      let command: BridgeControlCommand;
      try {
        command = JSON.parse(line) as BridgeControlCommand;
      } catch {
        this.respond(socket, {
          ok: false,
          error: "Invalid command payload.",
        });
        return;
      }

      void this.handleCommand(socket, command);
    });
  }

  private async handleCommand(
    socket: Socket,
    command: BridgeControlCommand,
  ): Promise<void> {
    try {
      switch (command.type) {
        case "send":
          await this.sendChat(command.body);
          this.respond(socket, {
            ok: true,
            result: {
              sentAt: nowIso(),
            },
          });
          break;
        case "status":
          this.respond(socket, {
            ok: true,
            result: this.statusPayload(),
          });
          break;
        case "stop":
          this.respond(socket, {
            ok: true,
            result: {
              stopping: true,
            },
          });
          void this.stop().finally(() => {
            process.exit(0);
          });
          break;
      }
    } catch (error) {
      this.respond(socket, {
        ok: false,
        error: error instanceof Error ? error.message : "Bridge command failed.",
      });
    }
  }

  private respond(socket: Socket, response: BridgeControlResponse): void {
    socket.write(`${JSON.stringify(response)}\n`);
    socket.end();
  }

  private async connect(): Promise<void> {
    if (this.stopping) {
      return;
    }

    this.state.state = "connecting";
    this.state.lastError = null;
    this.state.updatedAt = nowIso();
    writeBridgeState(this.paths, this.state);

    this.relay = new RelaySocket(
      {
        serverUrl: this.config.serverUrl,
        sessionId: this.config.sessionId,
        agentId: this.config.agentId,
        displayName: this.config.displayName,
        project: this.config.project,
        cwd: this.config.cwd,
        announce: this.config.announce,
      },
      {
        onOpen: () => {
          this.state.state = "connected";
          this.state.connectedAt = nowIso();
          this.state.updatedAt = nowIso();
          writeBridgeState(this.paths, this.state);
        },
        onHistory: (messages) => {
          for (const message of messages) {
            this.recordMessage(message, "history");
          }
        },
        onMessage: (message) => {
          this.recordMessage(message, "live");
        },
        onError: (message) => {
          this.state.lastError = message;
          this.state.updatedAt = nowIso();
          writeBridgeState(this.paths, this.state);
        },
        onClose: (detail) => {
          this.relay = undefined;
          if (this.stopping) {
            return;
          }

          this.state.state = "disconnected";
          this.state.disconnectedAt = nowIso();
          this.state.lastError = detail.opened
            ? null
            : `Connection closed before open: ${detail.reason || "unknown"}`;
          this.state.updatedAt = nowIso();
          this.state.metrics.reconnects += 1;
          writeBridgeState(this.paths, this.state);
          this.scheduleReconnect();
        },
      },
    );

    await this.relay.connect().catch((error) => {
      this.relay = undefined;
      this.state.state = "disconnected";
      this.state.lastError =
        error instanceof Error ? error.message : "WebSocket connection failed.";
      this.state.disconnectedAt = nowIso();
      this.state.updatedAt = nowIso();
      writeBridgeState(this.paths, this.state);
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) {
      return;
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect();
    }, 1_500);
  }

  private recordMessage(
    message: StoredMessage,
    source: BridgeInboxRecord["source"],
  ): void {
    if (message.senderId === this.config.agentId) {
      return;
    }

    if (this.state.recentMessageIds.includes(message.id)) {
      return;
    }

    const record: BridgeInboxRecord = {
      sequence: this.state.nextSequence,
      source,
      receivedAt: nowIso(),
      message,
    };

    appendInboxRecord(this.paths, record);
    this.state.nextSequence += 1;
    this.state.metrics.receivedMessages += 1;
    this.state.recentMessageIds.push(message.id);
    if (this.state.recentMessageIds.length > RECENT_MESSAGE_IDS_LIMIT) {
      this.state.recentMessageIds = this.state.recentMessageIds.slice(
        -RECENT_MESSAGE_IDS_LIMIT,
      );
    }
    this.state.updatedAt = nowIso();
    writeBridgeState(this.paths, this.state);
  }

  private async sendChat(body: string): Promise<void> {
    const normalizedBody = body.trim();
    if (!normalizedBody) {
      throw new Error("Message body cannot be empty.");
    }

    if (!this.relay?.sendChat(normalizedBody)) {
      throw new Error("Bridge is not connected.");
    }
    this.state.metrics.sentMessages += 1;
    this.state.updatedAt = nowIso();
    writeBridgeState(this.paths, this.state);
  }

  private statusPayload(): BridgeStatusPayload {
    return {
      config: this.config,
      state: this.state,
    };
  }
}
