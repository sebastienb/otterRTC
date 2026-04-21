import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { basename } from "node:path";

export function nowIso(): string {
  return new Date().toISOString();
}

export function generateSessionId(): string {
  return randomBytes(4).toString("hex");
}

export function generateEntityId(): string {
  return randomBytes(8).toString("hex");
}

export function defaultAgentId(): string {
  return `${hostname().split(".")[0]}-${process.pid}`;
}

export function defaultProjectName(cwd: string): string {
  return basename(cwd) || "workspace";
}
