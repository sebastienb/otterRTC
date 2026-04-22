import { existsSync, openSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { basename } from "node:path";
import { InvalidArgumentError } from "commander";
import { defaultAgentId, defaultProjectName, nowIso } from "../shared/ids.js";
import { writeCurrentSession } from "../shared/current-session.js";
import { normalizeServerUrl } from "../shared/urls.js";
import type { BridgePaths } from "./paths.js";
import { buildBridgePaths, buildBridgePathsFromDir } from "./paths.js";
import type {
  BridgeConfig,
  BridgeInboxRecord,
  BridgeStatusPayload,
} from "./protocol.js";
import {
  BridgeDaemon,
} from "./daemon.js";
import {
  defaultBridgeCursor,
  defaultBridgeState,
  ensureBridgeDirectories,
  readBridgeConfig,
  readBridgeCursor,
  readBridgeState,
  readCurrentBridge,
  readInboxRecords,
  writeBridgeConfig,
  writeBridgeCursor,
  writeBridgeState,
  writeCurrentBridge,
} from "./storage.js";
import { resolveBridgeTarget } from "./session-target.js";
import { getBridgeStatus, sendBridgeCommand } from "./control.js";

export interface ResolveBridgeLocatorOptions {
  rootDir?: string;
  bridgeDir?: string;
  session?: string;
  agentId?: string;
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      buffer += chunk;
    });
    process.stdin.on("end", () => {
      resolve(buffer);
    });
    process.stdin.on("error", reject);
  });
}

async function findSingleBridgeDir(rootDir: string): Promise<string | null> {
  const bridgesRoot = join(resolve(rootDir), ".otterrtc", "bridges");
  if (!existsSync(bridgesRoot)) {
    return null;
  }

  const sessionDirs = await readdir(bridgesRoot, { withFileTypes: true });
  const bridgeDirs: string[] = [];

  for (const sessionDir of sessionDirs) {
    if (!sessionDir.isDirectory()) {
      continue;
    }

    const agentDirs = await readdir(join(bridgesRoot, sessionDir.name), {
      withFileTypes: true,
    });
    for (const agentDir of agentDirs) {
      if (agentDir.isDirectory()) {
        bridgeDirs.push(join(bridgesRoot, sessionDir.name, agentDir.name));
      }
    }
  }

  return bridgeDirs.length === 1 ? bridgeDirs[0]! : null;
}

export async function resolveBridgePathsFromSelection(
  options: ResolveBridgeLocatorOptions,
): Promise<BridgePaths> {
  if (options.bridgeDir) {
    return buildBridgePathsFromDir(options.bridgeDir);
  }

  const rootDir = resolve(options.rootDir ?? process.cwd());
  if (options.session && options.agentId) {
    return buildBridgePaths(rootDir, options.session, options.agentId);
  }

  const fromCurrent = readCurrentBridge(
    buildBridgePaths(rootDir, "placeholder-session", "placeholder-agent"),
  );
  if (fromCurrent?.bridgeDir) {
    return buildBridgePathsFromDir(fromCurrent.bridgeDir);
  }

  const singleBridge = await findSingleBridgeDir(rootDir);
  if (singleBridge) {
    return buildBridgePathsFromDir(singleBridge);
  }

  throw new InvalidArgumentError(
    "Unable to determine bridge. Provide --bridge-dir or both --session and --agent.",
  );
}

function isProcessRunning(pid: number | null): boolean {
  if (!pid) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function toHookSafeText(value: string): string {
  return value.replace(/<\/system-reminder>/gi, "</system_reminder>");
}

function formatInboxRecord(record: BridgeInboxRecord): string {
  const timestamp = new Date(record.message.createdAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return `[${timestamp}] ${record.message.senderLabel}: ${record.message.body}`;
}

export async function startBridge(options: {
  rootDir?: string;
  sessionUrl?: string;
  server?: string;
  session?: string;
  agentId?: string;
  displayName?: string;
  project?: string;
  cwd?: string;
  announce?: boolean;
  foreground?: boolean;
}): Promise<{
  bridgeDir: string;
  config: BridgeConfig;
}> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const cwd = resolve(options.cwd ?? rootDir);
  const target = resolveBridgeTarget({
    sessionUrl: options.sessionUrl,
    server: options.server,
    session: options.session,
  });
  const agentId = options.agentId ?? defaultAgentId();
  const displayName = options.displayName ?? agentId;
  const project = options.project ?? defaultProjectName(cwd);
  const paths = buildBridgePaths(rootDir, target.sessionId, agentId);
  ensureBridgeDirectories(paths);

  const existingState = readBridgeState(paths);
  const existingConfig = readBridgeConfig(paths);
  if (existingState?.controlPort && isProcessRunning(existingState.pid)) {
    try {
      await getBridgeStatus(paths);
      writeCurrentBridge(paths, {
        bridgeDir: paths.bridgeDir,
        sessionId: target.sessionId,
        agentId,
      });
      return {
        bridgeDir: paths.bridgeDir,
        config: existingConfig ?? {
          serverUrl: normalizeServerUrl(target.serverUrl),
          sessionId: target.sessionId,
          agentId,
          displayName,
          project,
          cwd,
          announce: options.announce ?? false,
          createdAt: nowIso(),
        },
      };
    } catch {
      // Stale control state; fall through to respawn.
    }
  }

  const config: BridgeConfig = {
    serverUrl: normalizeServerUrl(target.serverUrl),
    sessionId: target.sessionId,
    agentId,
    displayName,
    project,
    cwd,
    announce: options.announce ?? false,
    createdAt: nowIso(),
  };

  writeBridgeConfig(paths, config);
  const nextState = {
    ...(existingState ?? defaultBridgeState()),
    pid: null,
    controlPort: null,
    startedAt: nowIso(),
    updatedAt: nowIso(),
    state: "starting" as const,
    lastError: null,
  };
  writeBridgeState(paths, {
    ...nextState,
  });
  if (!existsSync(paths.cursorPath)) {
    writeBridgeCursor(paths, defaultBridgeCursor());
  }
  writeCurrentBridge(paths, {
    bridgeDir: paths.bridgeDir,
    sessionId: target.sessionId,
    agentId,
  });
  writeCurrentSession(rootDir, {
    serverUrl: config.serverUrl,
    sessionId: config.sessionId,
  });

  if (options.foreground) {
    const daemon = new BridgeDaemon(paths, config);
    await daemon.start();
    attachDaemonShutdown(daemon);
    return {
      bridgeDir: paths.bridgeDir,
      config,
    };
  }

  const logFd = openSync(paths.logPath, "a");
  const child = spawn(
    process.execPath,
    [...process.execArgv, process.argv[1]!, "bridge:daemon", "--bridge-dir", paths.bridgeDir],
    {
      cwd: rootDir,
      detached: true,
      stdio: ["ignore", logFd, logFd],
    },
  );
  child.unref();

  const startedAt = Date.now();
  while (Date.now() - startedAt < 7_500) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const state = readBridgeState(paths);
    if (state?.controlPort && isProcessRunning(state.pid)) {
      return {
        bridgeDir: paths.bridgeDir,
        config,
      };
    }
  }

  throw new Error(`Timed out waiting for bridge to start. See ${paths.logPath}.`);
}

function attachDaemonShutdown(daemon: BridgeDaemon): void {
  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) {
      return;
    }

    stopping = true;
    await daemon.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

export async function runBridgeDaemon(bridgeDir: string): Promise<void> {
  const paths = buildBridgePathsFromDir(bridgeDir);
  const config = readBridgeConfig(paths);
  if (!config) {
    throw new Error(`Bridge config not found in ${bridgeDir}.`);
  }

  const daemon = new BridgeDaemon(paths, config);
  await daemon.start();
  attachDaemonShutdown(daemon);
}

export async function bridgeStatus(paths: BridgePaths): Promise<BridgeStatusPayload> {
  try {
    return await getBridgeStatus(paths);
  } catch {
    const config = readBridgeConfig(paths);
    const state = readBridgeState(paths);
    if (!config || !state) {
      throw new Error("Bridge is not configured.");
    }

    return {
      config,
      state,
    };
  }
}

export async function bridgeSend(
  paths: BridgePaths,
  body?: string,
): Promise<{ sentAt: string }> {
  const message = body ?? (process.stdin.isTTY ? "" : await readStdin());
  if (!message.trim()) {
    throw new InvalidArgumentError("Provide --message or pipe message text on stdin.");
  }

  return sendBridgeCommand<{ sentAt: string }>(paths, {
    type: "send",
    body: message,
  });
}

export function bridgeDrain(
  paths: BridgePaths,
  options: {
    peek?: boolean;
    format?: "text" | "json" | "claude-hook";
  },
): string {
  const format = options.format ?? "text";
  const cursor = readBridgeCursor(paths);
  const unread = readInboxRecords(paths).filter(
    (record) => record.sequence > cursor.lastDrainedSequence,
  );

  if (!options.peek && unread.length > 0) {
    writeBridgeCursor(paths, {
      lastDrainedSequence: unread[unread.length - 1]!.sequence,
      updatedAt: nowIso(),
    });
  }

  if (format === "json") {
    return JSON.stringify(unread, null, 2);
  }

  if (format === "claude-hook") {
    if (unread.length === 0) {
      return "";
    }

    const body = unread.map((record) => `- ${formatInboxRecord(record)}`).join("\n");
    return `<system-reminder>New OtterRTC messages:\n${toHookSafeText(body)}\n</system-reminder>`;
  }

  if (unread.length === 0) {
    return "No unread OtterRTC messages.";
  }

  return unread.map((record) => formatInboxRecord(record)).join("\n");
}

export async function bridgeStop(paths: BridgePaths): Promise<void> {
  await sendBridgeCommand(paths, {
    type: "stop",
  });
}

export function formatBridgeStatus(status: BridgeStatusPayload): string {
  const { config, state } = status;
  const lines = [
    `bridge ${basename(config.cwd ?? config.sessionId)}`,
    `session ${config.sessionId}`,
    `agent ${config.agentId} (${config.displayName})`,
    `server ${config.serverUrl}`,
    `state ${state.state}`,
  ];

  if (state.controlPort) {
    lines.push(`control 127.0.0.1:${state.controlPort}`);
  }

  if (state.lastError) {
    lines.push(`error ${state.lastError}`);
  }

  lines.push(
    `metrics recv=${state.metrics.receivedMessages} sent=${state.metrics.sentMessages} reconnects=${state.metrics.reconnects}`,
  );

  return lines.join("\n");
}
