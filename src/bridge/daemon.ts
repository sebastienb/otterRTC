import { createServer, type Socket } from "node:net";
import WebSocket from "ws";
import { buildWebSocketUrl } from "../shared/urls.js";
import { nowIso } from "../shared/ids.js";
import type {
  ServerSocketMessage,
  StoredMessage,
} from "../shared/protocol.js";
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
  private socket?: WebSocket;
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

    this.socket?.close(1000, "Bridge stopping");
    this.socket = undefined;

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

    const url = buildWebSocketUrl(this.config.serverUrl, {
      sessionId: this.config.sessionId,
      agentId: this.config.agentId,
      displayName: this.config.displayName,
      project: this.config.project,
      cwd: this.config.cwd,
    });
    const effectiveUrl = new URL(url);
    effectiveUrl.searchParams.set("announce", this.config.announce ? "1" : "0");

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(effectiveUrl.toString());
      let opened = false;

      socket.once("open", () => {
        opened = true;
        this.socket = socket;
        this.state.state = "connected";
        this.state.connectedAt = nowIso();
        this.state.updatedAt = nowIso();
        writeBridgeState(this.paths, this.state);
        resolve();
      });

      socket.on("message", (payload) => {
        this.handleServerMessage(payload.toString());
      });

      socket.on("close", (_code, reasonBuffer) => {
        this.socket = undefined;
        if (this.stopping) {
          return;
        }

        this.state.state = "disconnected";
        this.state.disconnectedAt = nowIso();
        this.state.lastError = opened
          ? null
          : `Connection closed before open: ${reasonBuffer.toString() || "unknown"}`;
        this.state.updatedAt = nowIso();
        this.state.metrics.reconnects += 1;
        writeBridgeState(this.paths, this.state);
        this.scheduleReconnect();
      });

      socket.on("error", (error) => {
        this.state.lastError = error.message;
        this.state.updatedAt = nowIso();
        writeBridgeState(this.paths, this.state);

        if (!opened) {
          reject(error);
        }
      });
    }).catch((error) => {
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

  private handleServerMessage(rawPayload: string): void {
    let payload: ServerSocketMessage;

    try {
      payload = JSON.parse(rawPayload) as ServerSocketMessage;
    } catch {
      this.state.lastError = "Received malformed server payload.";
      this.state.updatedAt = nowIso();
      writeBridgeState(this.paths, this.state);
      return;
    }

    switch (payload.type) {
      case "history":
        for (const message of payload.messages) {
          this.recordMessage(message, "history");
        }
        break;
      case "message":
        this.recordMessage(payload.message, "live");
        break;
      case "error":
        this.state.lastError = payload.error;
        this.state.updatedAt = nowIso();
        writeBridgeState(this.paths, this.state);
        break;
      case "session":
      case "participants":
      case "pong":
        break;
    }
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

    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error("Bridge is not connected.");
    }

    this.socket.send(
      JSON.stringify({
        type: "chat",
        body: normalizedBody,
        project: this.config.project,
        cwd: this.config.cwd,
      }),
    );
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
