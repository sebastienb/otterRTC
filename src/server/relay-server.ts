import { createServer, type Server as HttpServer } from "node:http";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { nowIso } from "../shared/ids.js";
import { buildSessionShareUrl } from "../shared/urls.js";
import {
  clampHistoryLimit,
  clampHistoryLimitAllowZero,
  DEFAULT_HISTORY_LIMIT,
  isClientSocketMessage,
  MAX_MESSAGE_LENGTH,
  normalizeOptionalText,
  type ParticipantSummary,
  type SessionSummary,
  type ServerSocketMessage,
  type StoredMessage,
} from "../shared/protocol.js";
import { generateEntityId } from "../shared/ids.js";
import { OtterStore } from "./store.js";

interface RelayServerOptions {
  host: string;
  port: number;
  dbPath: string;
  historyLimit?: number;
}

interface LiveConnection extends ParticipantSummary {
  connectionId: string;
  sessionId: string;
  socket: WebSocket;
  announceJoinLeave: boolean;
}

export class RelayServer {
  private readonly app = express();
  private readonly httpServer: HttpServer;
  private readonly wsServer = new WebSocketServer({ noServer: true });
  private readonly store: OtterStore;
  private readonly rooms = new Map<string, Map<string, LiveConnection>>();
  private readonly historyLimit: number;

  constructor(private readonly options: RelayServerOptions) {
    this.historyLimit = clampHistoryLimit(
      options.historyLimit,
      DEFAULT_HISTORY_LIMIT,
    );
    this.store = new OtterStore(options.dbPath);
    this.httpServer = createServer(this.app);
    this.configureHttp();
    this.configureSockets();
  }

  get address(): string {
    return `http://${this.options.host}:${this.options.port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.httpServer.listen(this.options.port, this.options.host, resolve);
    });
  }

  async stop(): Promise<void> {
    for (const room of this.rooms.values()) {
      for (const connection of room.values()) {
        connection.socket.close(1001, "Server shutting down");
      }
    }

    await new Promise<void>((resolve, reject) => {
      this.wsServer.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.httpServer.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });

    this.store.close();
  }

  private configureHttp(): void {
    this.app.disable("x-powered-by");
    this.app.use(express.json({ limit: "32kb" }));

    this.app.get("/health", (_request, response) => {
      response.json({
        ok: true,
        rooms: this.rooms.size,
        uptimeSeconds: Math.round(process.uptime()),
      });
    });

    this.app.post("/api/sessions", (request, response) => {
      const title = normalizeOptionalText(request.body?.title);
      const session = this.store.createSession({ title });
      response.status(201).json({
        session,
        shareUrl: buildSessionShareUrl(
          this.inferPublicBaseUrl(
            request.headers.host ?? null,
            request.headers["x-forwarded-proto"],
          ),
          session.id,
        ),
      });
    });

    this.app.get("/api/sessions", (request, response) => {
      const limit = clampHistoryLimit(request.query.limit, 50);
      const sessions = this.store.listSessions(limit).map((session) =>
        this.toSessionSummary(session),
      );

      response.json({
        sessions,
      });
    });

    this.app.get("/api/sessions/:sessionId", (request, response) => {
      const session = this.store.getSession(request.params.sessionId);
      if (!session) {
        response.status(404).json({ error: "Session not found." });
        return;
      }

      response.json({
        session,
        participants: this.listParticipants(request.params.sessionId),
      });
    });

    this.app.get("/api/sessions/:sessionId/messages", (request, response) => {
      const session = this.store.getSession(request.params.sessionId);
      if (!session) {
        response.status(404).json({ error: "Session not found." });
        return;
      }

      const limit = clampHistoryLimit(request.query.limit);
      response.json({
        messages: this.store.listMessages(request.params.sessionId, limit),
      });
    });
  }

  private configureSockets(): void {
    this.httpServer.on("upgrade", (request, socket, head) => {
      const host = request.headers.host ?? `${this.options.host}:${this.options.port}`;
      const url = new URL(request.url ?? "/", `http://${host}`);

      if (url.pathname !== "/ws") {
        socket.destroy();
        return;
      }

      const sessionId = normalizeOptionalText(url.searchParams.get("session_id"));
      const agentId = normalizeOptionalText(url.searchParams.get("agent_id"));
      const displayName =
        normalizeOptionalText(url.searchParams.get("display_name")) ?? agentId;
      const announceJoinLeave = !["0", "false", "no"].includes(
        (url.searchParams.get("announce") ?? "").toLowerCase(),
      );
      const historyLimit = clampHistoryLimitAllowZero(
        url.searchParams.get("history_limit"),
        this.historyLimit,
      );

      if (!sessionId || !agentId || !displayName) {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }

      if (!this.store.getSession(sessionId)) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }

      this.wsServer.handleUpgrade(request, socket, head, (ws) => {
        this.handleConnection(ws, {
          sessionId,
          agentId,
          displayName,
          project: normalizeOptionalText(url.searchParams.get("project")),
          cwd: normalizeOptionalText(url.searchParams.get("cwd")),
          announceJoinLeave,
          historyLimit,
        });
      });
    });
  }

  private handleConnection(
    socket: WebSocket,
    options: {
      sessionId: string;
      agentId: string;
      displayName: string;
      project: string | null;
      cwd: string | null;
      announceJoinLeave: boolean;
      historyLimit: number;
    },
  ): void {
    const connectedAt = nowIso();
    const alreadyConnected = this.hasActiveAgent(options.sessionId, options.agentId);
    const connection: LiveConnection = {
      connectionId: generateEntityId(),
      sessionId: options.sessionId,
      agentId: options.agentId,
      displayName: options.displayName,
      project: options.project,
      cwd: options.cwd,
      connectedAt,
      lastSeenAt: connectedAt,
      lastMessageAt: null,
      isConnected: true,
      socket,
      announceJoinLeave: options.announceJoinLeave,
    };

    const room = this.getOrCreateRoom(options.sessionId);
    room.set(connection.connectionId, connection);
    this.store.touchParticipant({
      sessionId: options.sessionId,
      agentId: options.agentId,
      displayName: options.displayName,
      project: options.project,
      cwd: options.cwd,
      connected: true,
      seenAt: connectedAt,
    });

    socket.on("message", (payload) => {
      this.handleSocketMessage(connection, payload.toString());
    });

    socket.on("close", () => {
      this.handleDisconnect(connection);
    });

    socket.on("error", () => {
      // Close events already drive our cleanup path.
    });

    this.send(socket, {
      type: "session",
      session: this.store.getSession(options.sessionId)!,
    });
    this.send(socket, {
      type: "history",
      messages:
        options.historyLimit > 0
          ? this.store.listMessages(options.sessionId, options.historyLimit)
          : [],
    });
    this.broadcastParticipants(options.sessionId);

    if (!alreadyConnected && connection.announceJoinLeave) {
      const joinMessage = this.store.saveMessage({
        sessionId: options.sessionId,
        kind: "system",
        senderId: "system",
        senderLabel: "system",
        body: `${connection.displayName} joined the session.`,
        project: connection.project,
        cwd: connection.cwd,
      });
      this.broadcastMessage(options.sessionId, joinMessage);
    }
  }

  private handleDisconnect(connection: LiveConnection): void {
    const room = this.rooms.get(connection.sessionId);
    if (!room || !room.delete(connection.connectionId)) {
      return;
    }

    const disconnectedAt = nowIso();
    this.store.touchParticipant({
      sessionId: connection.sessionId,
      agentId: connection.agentId,
      displayName: connection.displayName,
      project: connection.project,
      cwd: connection.cwd,
      seenAt: disconnectedAt,
    });

    const stillConnected = this.hasActiveAgent(
      connection.sessionId,
      connection.agentId,
    );

    if (room.size === 0) {
      this.rooms.delete(connection.sessionId);
    }

    this.broadcastParticipants(connection.sessionId);

    if (!stillConnected && connection.announceJoinLeave) {
      const leaveMessage = this.store.saveMessage({
        sessionId: connection.sessionId,
        kind: "system",
        senderId: "system",
        senderLabel: "system",
        body: `${connection.displayName} left the session.`,
        project: connection.project,
        cwd: connection.cwd,
      });
      this.broadcastMessage(connection.sessionId, leaveMessage);
    }
  }

  private handleSocketMessage(connection: LiveConnection, rawPayload: string): void {
    let payload: unknown;

    try {
      payload = JSON.parse(rawPayload);
    } catch {
      this.send(connection.socket, {
        type: "error",
        error: "Messages must be valid JSON.",
      });
      return;
    }

    if (!isClientSocketMessage(payload)) {
      this.send(connection.socket, {
        type: "error",
        error: "Unsupported message payload.",
      });
      return;
    }

    if (payload.type === "ping") {
      this.send(connection.socket, {
        type: "pong",
        sentAt: payload.sentAt,
        receivedAt: nowIso(),
      });
      return;
    }

    const body = payload.body.trim();
    if (!body) {
      this.send(connection.socket, {
        type: "error",
        error: "Message body cannot be empty.",
      });
      return;
    }

    if (body.length > MAX_MESSAGE_LENGTH) {
      this.send(connection.socket, {
        type: "error",
        error: `Message body exceeds ${MAX_MESSAGE_LENGTH} characters.`,
      });
      return;
    }

    const message = this.store.saveMessage({
      sessionId: connection.sessionId,
      kind: "chat",
      senderId: connection.agentId,
      senderLabel: connection.displayName,
      body,
      project: normalizeOptionalText(payload.project) ?? connection.project,
      cwd: normalizeOptionalText(payload.cwd) ?? connection.cwd,
    });
    this.store.touchParticipant({
      sessionId: connection.sessionId,
      agentId: connection.agentId,
      displayName: connection.displayName,
      project: message.project,
      cwd: message.cwd,
      seenAt: message.createdAt,
      messaged: true,
    });
    this.broadcastMessage(connection.sessionId, message);
    this.broadcastParticipants(connection.sessionId);
  }

  private getOrCreateRoom(sessionId: string): Map<string, LiveConnection> {
    const existing = this.rooms.get(sessionId);
    if (existing) {
      return existing;
    }

    const created = new Map<string, LiveConnection>();
    this.rooms.set(sessionId, created);
    return created;
  }

  private listParticipants(sessionId: string): ParticipantSummary[] {
    const room = this.rooms.get(sessionId);
    const connectedAgentIds = new Set<string>();

    if (room) {
      for (const connection of room.values()) {
        connectedAgentIds.add(connection.agentId);
      }
    }

    return this.store.listParticipants(sessionId, connectedAgentIds);
  }

  private toSessionSummary(session: {
    id: string;
    title: string | null;
    createdAt: string;
    updatedAt: string;
  }): SessionSummary {
    const participants = this.listParticipants(session.id);

    return {
      ...session,
      participantCount: participants.length,
      connectedParticipantCount: participants.filter(
        (participant) => participant.isConnected,
      ).length,
    };
  }

  private inferPublicBaseUrl(
    hostHeader: string | null,
    forwardedProtoHeader: string | string[] | undefined,
  ): string {
    const rawProtocol = Array.isArray(forwardedProtoHeader)
      ? forwardedProtoHeader[0]
      : forwardedProtoHeader;
    const protocol =
      normalizeOptionalText(rawProtocol)?.split(",")[0]?.trim() ?? "http";

    const host =
      normalizeOptionalText(hostHeader) ??
      (this.options.host === "0.0.0.0"
        ? `localhost:${this.options.port}`
        : `${this.options.host}:${this.options.port}`);

    return `${protocol}://${host}`;
  }

  private hasActiveAgent(sessionId: string, agentId: string): boolean {
    const room = this.rooms.get(sessionId);
    if (!room) {
      return false;
    }

    for (const connection of room.values()) {
      if (connection.agentId === agentId) {
        return true;
      }
    }

    return false;
  }

  private broadcastParticipants(sessionId: string): void {
    this.broadcast(sessionId, {
      type: "participants",
      participants: this.listParticipants(sessionId),
    });
  }

  private broadcastMessage(sessionId: string, message: StoredMessage): void {
    this.broadcast(sessionId, {
      type: "message",
      message,
    });
  }

  private broadcast(sessionId: string, payload: ServerSocketMessage): void {
    const room = this.rooms.get(sessionId);
    if (!room) {
      return;
    }

    for (const connection of room.values()) {
      this.send(connection.socket, payload);
    }
  }

  private send(socket: WebSocket, payload: ServerSocketMessage): void {
    if (socket.readyState !== socket.OPEN) {
      return;
    }

    socket.send(JSON.stringify(payload));
  }
}
