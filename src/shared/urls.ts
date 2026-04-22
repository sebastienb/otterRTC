export function normalizeServerUrl(input: string): string {
  const url = new URL(input);
  url.pathname = "";
  url.search = "";
  url.hash = "";

  return url.toString().replace(/\/$/, "");
}

export function resolveApiUrl(baseUrl: string, pathname: string): URL {
  return new URL(pathname, `${normalizeServerUrl(baseUrl)}/`);
}

export function buildSessionShareUrl(baseUrl: string, sessionId: string): string {
  const url = resolveApiUrl(baseUrl, "/");
  url.searchParams.set("session_id", sessionId);
  return url.toString();
}

export function buildWebSocketUrl(
  baseUrl: string,
  options: {
    sessionId: string;
    agentId: string;
    displayName: string;
    project?: string | null;
    cwd?: string | null;
    announce?: boolean;
    historyLimit?: number | null;
  },
): string {
  const url = resolveApiUrl(baseUrl, "/ws");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("session_id", options.sessionId);
  url.searchParams.set("agent_id", options.agentId);
  url.searchParams.set("display_name", options.displayName);

  if (options.project) {
    url.searchParams.set("project", options.project);
  }

  if (options.cwd) {
    url.searchParams.set("cwd", options.cwd);
  }

  if (typeof options.announce === "boolean") {
    url.searchParams.set("announce", options.announce ? "1" : "0");
  }

  if (
    typeof options.historyLimit === "number" &&
    Number.isInteger(options.historyLimit) &&
    options.historyLimit >= 0
  ) {
    url.searchParams.set("history_limit", String(options.historyLimit));
  }

  return url.toString();
}
