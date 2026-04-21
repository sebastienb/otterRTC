import type { StoredMessage } from "../shared/protocol.js";

export type BridgeConnectionState =
  | "starting"
  | "connecting"
  | "connected"
  | "disconnected"
  | "stopped";

export interface BridgeConfig {
  serverUrl: string;
  sessionId: string;
  agentId: string;
  displayName: string;
  project: string | null;
  cwd: string | null;
  announce: boolean;
  createdAt: string;
}

export interface BridgeState {
  pid: number | null;
  controlPort: number | null;
  startedAt: string | null;
  updatedAt: string;
  state: BridgeConnectionState;
  lastError: string | null;
  connectedAt: string | null;
  disconnectedAt: string | null;
  metrics: {
    receivedMessages: number;
    sentMessages: number;
    reconnects: number;
  };
  nextSequence: number;
  recentMessageIds: string[];
}

export interface BridgeCursor {
  lastDrainedSequence: number;
  updatedAt: string;
}

export interface BridgeInboxRecord {
  sequence: number;
  source: "history" | "live";
  receivedAt: string;
  message: StoredMessage;
}

export interface BridgeStatusPayload {
  config: BridgeConfig;
  state: BridgeState;
}

export interface BridgeSendCommand {
  type: "send";
  body: string;
}

export interface BridgeStatusCommand {
  type: "status";
}

export interface BridgeStopCommand {
  type: "stop";
}

export type BridgeControlCommand =
  | BridgeSendCommand
  | BridgeStatusCommand
  | BridgeStopCommand;

export interface BridgeCommandSuccessResponse {
  ok: true;
  result?: unknown;
}

export interface BridgeCommandErrorResponse {
  ok: false;
  error: string;
}

export type BridgeControlResponse =
  | BridgeCommandSuccessResponse
  | BridgeCommandErrorResponse;
