import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

export interface BridgePaths {
  rootDir: string;
  metadataDir: string;
  bridgeDir: string;
  configPath: string;
  statePath: string;
  cursorPath: string;
  inboxPath: string;
  logPath: string;
  currentPath: string;
}

function sanitizePart(value: string): string {
  const base = value.trim().replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  const safeBase = base.length > 0 ? base : "bridge";
  const hash = createHash("sha1").update(value).digest("hex").slice(0, 8);
  return `${safeBase}-${hash}`;
}

export function buildBridgePaths(
  rootDir: string,
  sessionId: string,
  agentId: string,
): BridgePaths {
  const resolvedRoot = resolve(rootDir);
  const metadataDir = join(resolvedRoot, ".otterrtc");
  const bridgeDir = join(
    metadataDir,
    "bridges",
    sanitizePart(sessionId),
    sanitizePart(agentId),
  );

  return {
    rootDir: resolvedRoot,
    metadataDir,
    bridgeDir,
    configPath: join(bridgeDir, "config.json"),
    statePath: join(bridgeDir, "state.json"),
    cursorPath: join(bridgeDir, "cursor.json"),
    inboxPath: join(bridgeDir, "inbox.jsonl"),
    logPath: join(bridgeDir, "daemon.log"),
    currentPath: join(metadataDir, "current-bridge.json"),
  };
}

export function buildBridgePathsFromDir(bridgeDir: string): BridgePaths {
  const resolvedBridgeDir = resolve(bridgeDir);
  const metadataDir = resolve(resolvedBridgeDir, "..", "..");
  const rootDir = resolve(metadataDir, "..");

  return {
    rootDir,
    metadataDir,
    bridgeDir: resolvedBridgeDir,
    configPath: join(resolvedBridgeDir, "config.json"),
    statePath: join(resolvedBridgeDir, "state.json"),
    cursorPath: join(resolvedBridgeDir, "cursor.json"),
    inboxPath: join(resolvedBridgeDir, "inbox.jsonl"),
    logPath: join(resolvedBridgeDir, "daemon.log"),
    currentPath: join(metadataDir, "current-bridge.json"),
  };
}
