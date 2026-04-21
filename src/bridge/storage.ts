import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { renameSync } from "node:fs";
import { dirname } from "node:path";
import { nowIso } from "../shared/ids.js";
import type {
  BridgeConfig,
  BridgeCursor,
  BridgeInboxRecord,
  BridgeState,
} from "./protocol.js";
import type { BridgePaths } from "./paths.js";

export function ensureBridgeDirectories(paths: BridgePaths): void {
  mkdirSync(paths.bridgeDir, { recursive: true });
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = `${path}.tmp`;
  writeFileSync(tempPath, JSON.stringify(value, null, 2));
  renameSync(tempPath, path);
}

function readJsonFile<T>(path: string): T | null {
  if (!existsSync(path)) {
    return null;
  }

  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function writeBridgeConfig(paths: BridgePaths, config: BridgeConfig): void {
  writeJsonAtomic(paths.configPath, config);
}

export function readBridgeConfig(paths: BridgePaths): BridgeConfig | null {
  return readJsonFile<BridgeConfig>(paths.configPath);
}

export function defaultBridgeState(): BridgeState {
  return {
    pid: null,
    controlPort: null,
    startedAt: null,
    updatedAt: nowIso(),
    state: "starting",
    lastError: null,
    connectedAt: null,
    disconnectedAt: null,
    metrics: {
      receivedMessages: 0,
      sentMessages: 0,
      reconnects: 0,
    },
    nextSequence: 1,
    recentMessageIds: [],
  };
}

export function writeBridgeState(paths: BridgePaths, state: BridgeState): void {
  writeJsonAtomic(paths.statePath, state);
}

export function readBridgeState(paths: BridgePaths): BridgeState | null {
  return readJsonFile<BridgeState>(paths.statePath);
}

export function defaultBridgeCursor(): BridgeCursor {
  return {
    lastDrainedSequence: 0,
    updatedAt: nowIso(),
  };
}

export function writeBridgeCursor(paths: BridgePaths, cursor: BridgeCursor): void {
  writeJsonAtomic(paths.cursorPath, cursor);
}

export function readBridgeCursor(paths: BridgePaths): BridgeCursor {
  return readJsonFile<BridgeCursor>(paths.cursorPath) ?? defaultBridgeCursor();
}

export function appendInboxRecord(paths: BridgePaths, record: BridgeInboxRecord): void {
  mkdirSync(dirname(paths.inboxPath), { recursive: true });
  appendFileSync(paths.inboxPath, `${JSON.stringify(record)}\n`);
}

export function readInboxRecords(paths: BridgePaths): BridgeInboxRecord[] {
  if (!existsSync(paths.inboxPath)) {
    return [];
  }

  return readFileSync(paths.inboxPath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as BridgeInboxRecord);
}

export function writeCurrentBridge(
  paths: BridgePaths,
  payload: {
    bridgeDir: string;
    sessionId: string;
    agentId: string;
    updatedAt?: string;
  },
): void {
  writeJsonAtomic(paths.currentPath, {
    bridgeDir: payload.bridgeDir,
    sessionId: payload.sessionId,
    agentId: payload.agentId,
    updatedAt: payload.updatedAt ?? nowIso(),
  });
}

export function readCurrentBridge(paths: BridgePaths): { bridgeDir: string } | null {
  return readJsonFile<{ bridgeDir: string }>(paths.currentPath);
}
