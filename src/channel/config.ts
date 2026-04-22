import { hostname } from "node:os";
import { resolve } from "node:path";
import { readCurrentSession } from "../shared/current-session.js";
import { defaultProjectName } from "../shared/ids.js";
import { clampHistoryLimitAllowZero, normalizeOptionalText } from "../shared/protocol.js";
import { resolveSessionTarget } from "../shared/session-target.js";

export interface ChannelConfig {
  serverUrl: string;
  sessionId: string;
  agentId: string;
  displayName: string;
  project: string | null;
  cwd: string | null;
  announce: boolean;
  historyLimit: number;
  includeSystemMessages: boolean;
}

export interface ResolveChannelConfigOptions {
  sessionUrl?: string;
  server?: string;
  session?: string;
  agentId?: string;
  displayName?: string;
  project?: string;
  cwd?: string;
  announce?: boolean;
  historyLimit?: number;
  includeSystemMessages?: boolean;
}

function parseBooleanEnv(value: string | undefined): boolean | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }

  return undefined;
}

function defaultClaudeAgentId(): string {
  return `claude-code-${hostname().split(".")[0]}-${process.pid}`;
}

function defaultClaudeDisplayName(): string {
  return "Claude Code";
}

export function resolveChannelConfig(
  options: ResolveChannelConfigOptions,
  env: NodeJS.ProcessEnv = process.env,
): ChannelConfig {
  const cwd = resolve(options.cwd ?? env.OTTERRTC_CWD ?? process.cwd());
  const explicitSessionUrl = options.sessionUrl ?? env.OTTERRTC_SESSION_URL;
  const explicitServer = options.server ?? env.OTTERRTC_SERVER_URL;
  const explicitSessionId = options.session ?? env.OTTERRTC_SESSION_ID;
  const target =
    explicitSessionUrl || explicitServer || explicitSessionId
      ? resolveSessionTarget({
          sessionUrl: explicitSessionUrl,
          server: explicitServer,
          session: explicitSessionId,
        })
      : (() => {
          const current = readCurrentSession(cwd);
          if (!current) {
            throw new Error(
              "No OtterRTC session configured. Provide --url/--server+--session, export OTTERRTC_SESSION_URL, or join/create a room from this repo first.",
            );
          }

          return {
            serverUrl: current.serverUrl,
            sessionId: current.sessionId,
          };
        })();
  const agentId =
    normalizeOptionalText(options.agentId) ??
    normalizeOptionalText(env.OTTERRTC_AGENT_ID) ??
    defaultClaudeAgentId();
  const displayName =
    normalizeOptionalText(options.displayName) ??
    normalizeOptionalText(env.OTTERRTC_DISPLAY_NAME) ??
    defaultClaudeDisplayName();
  const project =
    normalizeOptionalText(options.project) ??
    normalizeOptionalText(env.OTTERRTC_PROJECT) ??
    defaultProjectName(cwd);

  return {
    serverUrl: target.serverUrl,
    sessionId: target.sessionId,
    agentId,
    displayName,
    project,
    cwd,
    announce:
      options.announce ??
      parseBooleanEnv(env.OTTERRTC_ANNOUNCE) ??
      false,
    historyLimit: clampHistoryLimitAllowZero(
      options.historyLimit ?? env.OTTERRTC_CHANNEL_HISTORY ?? env.OTTERRTC_HISTORY_LIMIT,
      5,
    ),
    includeSystemMessages:
      options.includeSystemMessages ??
      parseBooleanEnv(env.OTTERRTC_CHANNEL_INCLUDE_SYSTEM) ??
      false,
  };
}

function shellEscape(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function formatChannelLaunchSnippet(config: ChannelConfig): string {
  const lines = [
    `export OTTERRTC_SESSION_URL=${shellEscape(`${config.serverUrl}/?session_id=${config.sessionId}`)}`,
    `export OTTERRTC_AGENT_ID=${shellEscape(config.agentId)}`,
    `export OTTERRTC_DISPLAY_NAME=${shellEscape(config.displayName)}`,
    `export OTTERRTC_PROJECT=${shellEscape(config.project ?? "")}`,
    `export OTTERRTC_CWD=${shellEscape(config.cwd ?? process.cwd())}`,
    `export OTTERRTC_CHANNEL_HISTORY=${shellEscape(String(config.historyLimit))}`,
  ];

  if (config.includeSystemMessages) {
    lines.push("export OTTERRTC_CHANNEL_INCLUDE_SYSTEM=1");
  }

  if (config.announce) {
    lines.push("export OTTERRTC_ANNOUNCE=1");
  }

  lines.push("claude --dangerously-load-development-channels server:otterrtc-channel");

  return lines.join("\n");
}
