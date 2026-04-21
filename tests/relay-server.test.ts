import assert from "node:assert/strict";
import test from "node:test";
import WebSocket, { type RawData } from "ws";
import { RelayServer } from "../src/server/relay-server.js";
import type { ParticipantSummary, ServerSocketMessage } from "../src/shared/protocol.js";

class SocketObserver {
  readonly socket: WebSocket;
  private readonly events: ServerSocketMessage[] = [];

  constructor(socket: WebSocket) {
    this.socket = socket;
    this.socket.on("message", (data: RawData) => {
      this.events.push(JSON.parse(data.toString()) as ServerSocketMessage);
    });
  }

  async waitForEvent<T extends ServerSocketMessage["type"]>(
  type: T,
  predicate?: (payload: Extract<ServerSocketMessage, { type: T }>) => boolean,
  ): Promise<Extract<ServerSocketMessage, { type: T }>> {
    const matchEvent = (): Extract<ServerSocketMessage, { type: T }> | null => {
      for (const event of this.events) {
        if (event.type !== type) {
          continue;
        }

        const typedEvent = event as Extract<ServerSocketMessage, { type: T }>;
        if (!predicate || predicate(typedEvent)) {
          return typedEvent;
        }
      }

      return null;
    };

    const existing = matchEvent();
    if (existing) {
      return existing;
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${type}.`));
      }, 5_000);

      const onMessage = (): void => {
        const matched = matchEvent();
        if (!matched) {
          return;
        }

        cleanup();
        resolve(matched);
      };

      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };

      const cleanup = (): void => {
        clearTimeout(timeout);
        this.socket.off("message", onMessage);
        this.socket.off("error", onError);
      };

      this.socket.on("message", onMessage);
      this.socket.on("error", onError);
    });
  }
}

function connectSocket(url: string): Promise<SocketObserver> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.once("open", () => resolve(new SocketObserver(socket)));
    socket.once("error", reject);
  });
}

function participantById(
  participants: ParticipantSummary[],
  agentId: string,
): ParticipantSummary | undefined {
  return participants.find((participant) => participant.agentId === agentId);
}

test("relay server keeps roster entries after websocket clients disconnect", async () => {
  const port = 3322;
  const server = new RelayServer({
    host: "127.0.0.1",
    port,
    dbPath: ":memory:",
  });

  await server.start();

  try {
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "presence-test" }),
    });
    const createPayload = (await createResponse.json()) as {
      session: { id: string };
    };

    const sessionId = createPayload.session.id;
    const baseUrl = `ws://127.0.0.1:${port}/ws?session_id=${sessionId}`;

    const tuiSocket = await connectSocket(
      `${baseUrl}&agent_id=tui&display_name=TUI&project=otterRTC`,
    );

    await tuiSocket.waitForEvent(
      "participants",
      (event) => participantById(event.participants, "tui")?.isConnected === true,
    );

    const claudeSocket = await connectSocket(
      `${baseUrl}&agent_id=claude&display_name=Claude&announce=0`,
    );

    const joinedParticipants = await tuiSocket.waitForEvent(
      "participants",
      (event) =>
        participantById(event.participants, "tui")?.isConnected === true &&
        participantById(event.participants, "claude")?.isConnected === true,
    );

    assert.equal(joinedParticipants.participants.length, 2);
    assert.equal(participantById(joinedParticipants.participants, "claude")?.isConnected, true);

    claudeSocket.socket.close(1000, "done");

    const afterDisconnect = await tuiSocket.waitForEvent(
      "participants",
      (event) =>
        participantById(event.participants, "tui")?.isConnected === true &&
        participantById(event.participants, "claude")?.isConnected === false,
    );

    assert.equal(afterDisconnect.participants.length, 2);
    assert.equal(participantById(afterDisconnect.participants, "claude")?.isConnected, false);
    assert.ok(participantById(afterDisconnect.participants, "claude")?.lastSeenAt);

    tuiSocket.socket.close(1000, "done");
  } finally {
    await server.stop();
  }
});

test("relay server lists sessions with newest activity first", async () => {
  const port = 3324;
  const server = new RelayServer({
    host: "127.0.0.1",
    port,
    dbPath: ":memory:",
  });

  await server.start();

  try {
    const createSession = async (title: string): Promise<string> => {
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({ title }),
      });
      const payload = (await response.json()) as { session: { id: string } };
      return payload.session.id;
    };

    const olderSessionId = await createSession("older");
    const newerSessionId = await createSession("newer");

    const olderSocket = await connectSocket(
      `ws://127.0.0.1:${port}/ws?session_id=${olderSessionId}&agent_id=alpha&display_name=Alpha`,
    );
    olderSocket.socket.send(
      JSON.stringify({
        type: "chat",
        body: "bump older session",
      }),
    );

    await olderSocket.waitForEvent(
      "message",
      (event) => event.message.body === "bump older session",
    );

    const response = await fetch(`http://127.0.0.1:${port}/api/sessions`);
    const payload = (await response.json()) as {
      sessions: Array<{
        id: string;
        participantCount: number;
        connectedParticipantCount: number;
      }>;
    };

    assert.equal(payload.sessions.length, 2);
    assert.equal(payload.sessions[0]?.id, olderSessionId);
    assert.equal(payload.sessions[1]?.id, newerSessionId);
    assert.equal(payload.sessions[0]?.participantCount, 1);
    assert.equal(payload.sessions[0]?.connectedParticipantCount, 1);

    olderSocket.socket.close(1000, "done");
  } finally {
    await server.stop();
  }
});

test("relay server returns a shareable session URL when creating a session", async () => {
  const port = 3325;
  const server = new RelayServer({
    host: "127.0.0.1",
    port,
    dbPath: ":memory:",
  });

  await server.start();

  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "share-url-test" }),
    });

    const payload = (await response.json()) as {
      session: { id: string };
      shareUrl: string;
    };

    assert.equal(
      payload.shareUrl,
      `http://127.0.0.1:${port}/?session_id=${payload.session.id}`,
    );
  } finally {
    await server.stop();
  }
});
