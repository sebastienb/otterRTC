import WebSocket from "ws";
import type {
  ParticipantSummary,
  ServerSocketMessage,
  SessionRecord,
  StoredMessage,
} from "./protocol.js";
import { buildWebSocketUrl } from "./urls.js";

export interface RelaySocketOptions {
  serverUrl: string;
  sessionId: string;
  agentId: string;
  displayName: string;
  project?: string | null;
  cwd?: string | null;
  announce?: boolean;
  historyLimit?: number | null;
}

export interface RelaySocketCloseDetail {
  code: number;
  reason: string;
  detail: string;
  opened: boolean;
  manual: boolean;
}

export interface RelaySocketHandlers {
  onOpen?: () => void;
  onConnectionChange?: (connected: boolean, detail: string) => void;
  onClose?: (detail: RelaySocketCloseDetail) => void;
  onSession?: (session: SessionRecord) => void;
  onHistory?: (messages: StoredMessage[]) => void;
  onParticipants?: (participants: ParticipantSummary[]) => void;
  onMessage?: (message: StoredMessage) => void;
  onError?: (message: string) => void;
}

export class RelaySocket {
  private socket?: WebSocket;
  private manualClose = false;

  constructor(
    private readonly options: RelaySocketOptions,
    private readonly handlers: RelaySocketHandlers,
  ) {}

  isConnected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  async connect(): Promise<void> {
    if (this.isConnected()) {
      return;
    }

    const url = buildWebSocketUrl(this.options.serverUrl, {
      sessionId: this.options.sessionId,
      agentId: this.options.agentId,
      displayName: this.options.displayName,
      project: this.options.project,
      cwd: this.options.cwd,
      announce: this.options.announce,
      historyLimit: this.options.historyLimit,
    });

    this.manualClose = false;

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(url);
      let settled = false;
      let opened = false;

      const fail = (error: Error): void => {
        if (settled) {
          return;
        }

        settled = true;
        reject(error);
      };

      socket.once("open", () => {
        this.socket = socket;
        opened = true;
        settled = true;
        this.handlers.onOpen?.();
        this.handlers.onConnectionChange?.(true, "Connected");
        resolve();
      });

      socket.on("message", (payload) => {
        this.handleServerMessage(payload.toString());
      });

      socket.on("close", (code, reasonBuffer) => {
        if (this.socket === socket) {
          this.socket = undefined;
        }

        const reason = reasonBuffer.toString() || "Connection closed";
        const detail = `${reason} (code ${code})`;

        if (!settled) {
          fail(new Error(detail));
          return;
        }

        const closeDetail: RelaySocketCloseDetail = {
          code,
          reason,
          detail,
          opened,
          manual: this.manualClose,
        };

        this.handlers.onClose?.(closeDetail);

        if (!this.manualClose) {
          this.handlers.onConnectionChange?.(false, detail);
        }
      });

      socket.on("error", (error) => {
        const message = error instanceof Error ? error.message : "WebSocket error";
        this.handlers.onError?.(message);

        if (!settled) {
          fail(error instanceof Error ? error : new Error(message));
        }
      });
    });
  }

  sendChat(body: string): boolean {
    if (!this.isConnected() || !this.socket) {
      return false;
    }

    this.socket.send(
      JSON.stringify({
        type: "chat",
        body,
        project: this.options.project,
        cwd: this.options.cwd,
      }),
    );

    return true;
  }

  close(reason = "Client exit"): void {
    this.manualClose = true;
    this.socket?.close(1000, reason);
    this.socket = undefined;
  }

  private handleServerMessage(rawPayload: string): void {
    let payload: ServerSocketMessage;

    try {
      payload = JSON.parse(rawPayload) as ServerSocketMessage;
    } catch {
      this.handlers.onError?.("Received malformed server payload.");
      return;
    }

    switch (payload.type) {
      case "session":
        this.handlers.onSession?.(payload.session);
        break;
      case "history":
        this.handlers.onHistory?.(payload.messages);
        break;
      case "participants":
        this.handlers.onParticipants?.(payload.participants);
        break;
      case "message":
        this.handlers.onMessage?.(payload.message);
        break;
      case "error":
        this.handlers.onError?.(payload.error);
        break;
      case "pong":
        break;
      default:
        this.handlers.onError?.("Received unknown server event.");
    }
  }
}
