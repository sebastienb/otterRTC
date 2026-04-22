import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { nowIso } from "./ids.js";

export interface CurrentSessionRecord {
  serverUrl: string;
  sessionId: string;
  shareUrl?: string;
  title?: string | null;
  updatedAt: string;
}

function currentSessionPath(rootDir: string): string {
  return join(resolve(rootDir), ".otterrtc", "current-session.json");
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = `${path}.tmp`;
  writeFileSync(tempPath, JSON.stringify(value, null, 2));
  renameSync(tempPath, path);
}

export function writeCurrentSession(
  rootDir: string,
  payload: Omit<CurrentSessionRecord, "updatedAt"> & { updatedAt?: string },
): void {
  writeJsonAtomic(currentSessionPath(rootDir), {
    ...payload,
    updatedAt: payload.updatedAt ?? nowIso(),
  });
}

export function readCurrentSession(rootDir: string): CurrentSessionRecord | null {
  const path = currentSessionPath(rootDir);
  if (!existsSync(path)) {
    return null;
  }

  return JSON.parse(readFileSync(path, "utf8")) as CurrentSessionRecord;
}
