import type {
  ParticipantSummary,
  SessionRecord,
  StoredMessage,
} from "../shared/protocol.js";
import { RelaySocket } from "../shared/relay-socket.js";
import type { ChannelConfig } from "./config.js";

const RECENT_MESSAGE_IDS_LIMIT = 500;

export interface ChannelEventPayload {
  [key: string]: unknown;
  content: string;
  meta: Record<string, string>;
}

export interface ChannelRuntimeHandlers {
  emitEvent: (payload: ChannelEventPayload) => Promise<void>;
  onDiagnostic?: (message: string) => void;
}

function formatTimestamp(isoTimestamp: string): string {
  return new Date(isoTimestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function participantLabel(participant: ParticipantSummary): string {
  if (participant.project) {
    return `${participant.displayName} (${participant.project})`;
  }

  return participant.displayName;
}

function formatTranscriptLine(message: StoredMessage): string {
  const prefix =
    message.kind === "system"
      ? "system"
      : message.senderLabel;
  return `[${formatTimestamp(message.createdAt)}] ${prefix}: ${message.body}`;
}

export class OtterRtcChannelRuntime {
  private relay?: RelaySocket;
  private reconnectTimer?: NodeJS.Timeout;
  private stopping = false;
  private hasConnected = false;
  private pendingSession: SessionRecord | null = null;
  private pendingHistory: StoredMessage[] | null = null;
  private pendingParticipants: ParticipantSummary[] | null = null;
  private initialSummaryEmitted = false;
  private queuedLiveMessages: StoredMessage[] = [];
  private recentMessageIds: string[] = [];

  constructor(
    private readonly config: ChannelConfig,
    private readonly handlers: ChannelRuntimeHandlers,
  ) {}

  async start(): Promise<void> {
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    this.relay?.close("Channel stopping");
    this.relay = undefined;
  }

  async reply(text: string): Promise<void> {
    const normalized = text.trim();
    if (!normalized) {
      throw new Error("Reply text cannot be empty.");
    }

    if (!this.relay?.sendChat(normalized)) {
      throw new Error("OtterRTC channel is not connected.");
    }
  }

  private async connect(): Promise<void> {
    if (this.stopping) {
      return;
    }

    this.resetPendingState();
    this.relay = new RelaySocket(
      {
        serverUrl: this.config.serverUrl,
        sessionId: this.config.sessionId,
        agentId: this.config.agentId,
        displayName: this.config.displayName,
        project: this.config.project,
        cwd: this.config.cwd,
        announce: this.config.announce,
        historyLimit: this.config.historyLimit,
      },
      {
        onHistory: (messages) => {
          this.pendingHistory = messages.filter((message) => this.shouldForwardMessage(message));
          void this.flushInitialSummaryIfReady();
        },
        onParticipants: (participants) => {
          this.pendingParticipants = participants;
          void this.flushInitialSummaryIfReady();
        },
        onSession: (session) => {
          this.pendingSession = session;
          void this.flushInitialSummaryIfReady();
        },
        onMessage: (message) => {
          if (!this.shouldForwardMessage(message)) {
            return;
          }

          if (!this.initialSummaryEmitted) {
            this.queuedLiveMessages.push(message);
            return;
          }

          void this.emitLiveMessage(message);
        },
        onClose: () => {
          this.relay = undefined;
          if (this.stopping) {
            return;
          }

          this.scheduleReconnect();
        },
        onError: (message) => {
          this.handlers.onDiagnostic?.(`OtterRTC channel error: ${message}`);
        },
      },
    );

    await this.relay.connect().catch((error) => {
      this.relay = undefined;
      this.handlers.onDiagnostic?.(
        `OtterRTC channel connect failed: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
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

  private resetPendingState(): void {
    this.pendingSession = null;
    this.pendingHistory = null;
    this.pendingParticipants = null;
    this.initialSummaryEmitted = false;
    this.queuedLiveMessages = [];
  }

  private isInitialSummaryReady(): boolean {
    return (
      this.pendingSession !== null &&
      this.pendingHistory !== null &&
      this.pendingParticipants !== null
    );
  }

  private async flushInitialSummaryIfReady(): Promise<void> {
    if (!this.isInitialSummaryReady()) {
      return;
    }

    const session = this.pendingSession!;
    const history = this.pendingHistory!;
    const participants = this.pendingParticipants!;
    const eventName = this.hasConnected ? "session_reconnect" : "session_start";

    const connectedPeers = participants.filter(
      (participant) =>
        participant.isConnected && participant.agentId !== this.config.agentId,
    );
    const lines = [
      `${
        this.hasConnected ? "Reconnected" : "Connected"
      } to OtterRTC session ${session.id}${session.title ? ` (${session.title})` : ""} as ${
        this.config.displayName
      }.`,
      connectedPeers.length > 0
        ? `Connected peers: ${connectedPeers.map(participantLabel).join(", ")}`
        : "No other peers are connected right now.",
      history.length > 0
        ? `Recent messages:\n${history.map(formatTranscriptLine).join("\n")}`
        : "No recent chat messages were replayed.",
    ];

    await this.handlers.emitEvent({
      content: lines.join("\n\n"),
      meta: {
        event: eventName,
        session_id: session.id,
        ...(session.title ? { session_title: session.title } : {}),
        agent_id: this.config.agentId,
        agent_label: this.config.displayName,
      },
    });

    this.hasConnected = true;
    this.initialSummaryEmitted = true;
    this.pendingSession = null;
    this.pendingHistory = null;
    this.pendingParticipants = null;

    const queued = [...this.queuedLiveMessages];
    this.queuedLiveMessages = [];
    for (const message of queued) {
      await this.emitLiveMessage(message);
    }
  }

  private shouldForwardMessage(message: StoredMessage): boolean {
    if (message.senderId === this.config.agentId) {
      return false;
    }

    if (!this.config.includeSystemMessages && message.kind === "system") {
      return false;
    }

    if (this.recentMessageIds.includes(message.id)) {
      return false;
    }

    this.recentMessageIds.push(message.id);
    if (this.recentMessageIds.length > RECENT_MESSAGE_IDS_LIMIT) {
      this.recentMessageIds = this.recentMessageIds.slice(-RECENT_MESSAGE_IDS_LIMIT);
    }

    return true;
  }

  private async emitLiveMessage(message: StoredMessage): Promise<void> {
    await this.handlers.emitEvent({
      content: message.body,
      meta: {
        event: "message",
        session_id: message.sessionId,
        message_id: message.id,
        sender_id: message.senderId,
        sender_label: message.senderLabel,
        kind: message.kind,
        created_at: message.createdAt,
        ...(message.project ? { project: message.project } : {}),
        ...(message.cwd ? { cwd: message.cwd } : {}),
      },
    });
  }
}
