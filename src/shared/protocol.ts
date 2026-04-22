export const DEFAULT_HISTORY_LIMIT = 100;
export const MAX_MESSAGE_LENGTH = 2_000;

export type MessageKind = "chat" | "system";

export interface SessionRecord {
  id: string;
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionSummary extends SessionRecord {
  participantCount: number;
  connectedParticipantCount: number;
}

export interface ParticipantSummary {
  agentId: string;
  displayName: string;
  project: string | null;
  cwd: string | null;
  connectedAt: string | null;
  lastSeenAt: string;
  lastMessageAt: string | null;
  isConnected: boolean;
}

export interface StoredMessage {
  id: string;
  sessionId: string;
  kind: MessageKind;
  senderId: string;
  senderLabel: string;
  body: string;
  project: string | null;
  cwd: string | null;
  createdAt: string;
}

export interface CreateSessionRequest {
  title?: string;
}

export interface CreateSessionResponse {
  session: SessionRecord;
  shareUrl: string;
}

export interface SessionDetailResponse {
  session: SessionRecord;
  participants: ParticipantSummary[];
}

export interface SessionMessagesResponse {
  messages: StoredMessage[];
}

export interface SessionListResponse {
  sessions: SessionSummary[];
}

export interface ClientChatSocketMessage {
  type: "chat";
  body: string;
  project?: string;
  cwd?: string;
}

export interface ClientPingSocketMessage {
  type: "ping";
  sentAt: string;
}

export type ClientSocketMessage =
  | ClientChatSocketMessage
  | ClientPingSocketMessage;

export interface ServerSessionSocketMessage {
  type: "session";
  session: SessionRecord;
}

export interface ServerHistorySocketMessage {
  type: "history";
  messages: StoredMessage[];
}

export interface ServerParticipantsSocketMessage {
  type: "participants";
  participants: ParticipantSummary[];
}

export interface ServerMessageSocketMessage {
  type: "message";
  message: StoredMessage;
}

export interface ServerErrorSocketMessage {
  type: "error";
  error: string;
}

export interface ServerPongSocketMessage {
  type: "pong";
  sentAt: string;
  receivedAt: string;
}

export type ServerSocketMessage =
  | ServerSessionSocketMessage
  | ServerHistorySocketMessage
  | ServerParticipantsSocketMessage
  | ServerMessageSocketMessage
  | ServerErrorSocketMessage
  | ServerPongSocketMessage;

export function normalizeOptionalText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

export function clampHistoryLimit(
  value: unknown,
  fallback = DEFAULT_HISTORY_LIMIT,
): number {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return Math.min(value, 500);
  }

  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return Math.min(parsed, 500);
    }
  }

  return fallback;
}

export function clampHistoryLimitAllowZero(
  value: unknown,
  fallback = DEFAULT_HISTORY_LIMIT,
): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return Math.min(value, 500);
  }

  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    if (Number.isInteger(parsed) && parsed >= 0) {
      return Math.min(parsed, 500);
    }
  }

  return fallback;
}

export function isClientSocketMessage(value: unknown): value is ClientSocketMessage {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Partial<ClientSocketMessage>;
  if (candidate.type === "chat") {
    return typeof candidate.body === "string";
  }

  if (candidate.type === "ping") {
    return typeof candidate.sentAt === "string";
  }

  return false;
}
