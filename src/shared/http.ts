import type {
  CreateSessionResponse,
  SessionDetailResponse,
  SessionListResponse,
  SessionMessagesResponse,
} from "./protocol.js";
import { resolveApiUrl } from "./urls.js";

async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;

    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) {
        message = body.error;
      }
    } catch {
      // Ignore non-JSON error bodies and keep the status text.
    }

    throw new Error(message);
  }

  return (await response.json()) as T;
}

export async function createSession(
  baseUrl: string,
  title?: string,
): Promise<CreateSessionResponse> {
  const response = await fetch(resolveApiUrl(baseUrl, "/api/sessions"), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(title ? { title } : {}),
  });

  return parseResponse<CreateSessionResponse>(response);
}

export async function fetchSessions(
  baseUrl: string,
  limit?: number,
): Promise<SessionListResponse> {
  const url = resolveApiUrl(baseUrl, "/api/sessions");

  if (limit) {
    url.searchParams.set("limit", String(limit));
  }

  const response = await fetch(url, {
    headers: {
      accept: "application/json",
    },
  });

  return parseResponse<SessionListResponse>(response);
}

export async function fetchSessionDetail(
  baseUrl: string,
  sessionId: string,
): Promise<SessionDetailResponse> {
  const response = await fetch(
    resolveApiUrl(baseUrl, `/api/sessions/${encodeURIComponent(sessionId)}`),
    {
      headers: {
        accept: "application/json",
      },
    },
  );

  return parseResponse<SessionDetailResponse>(response);
}

export async function fetchSessionMessages(
  baseUrl: string,
  sessionId: string,
  limit?: number,
): Promise<SessionMessagesResponse> {
  const url = resolveApiUrl(
    baseUrl,
    `/api/sessions/${encodeURIComponent(sessionId)}/messages`,
  );

  if (limit) {
    url.searchParams.set("limit", String(limit));
  }

  const response = await fetch(url, {
    headers: {
      accept: "application/json",
    },
  });

  return parseResponse<SessionMessagesResponse>(response);
}
