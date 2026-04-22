import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket, { type RawData } from "ws";
import type { ChannelEventPayload } from "../src/channel/runtime.js";
import { OtterRtcChannelRuntime } from "../src/channel/runtime.js";
import { RelayServer } from "../src/server/relay-server.js";
import type { ServerSocketMessage } from "../src/shared/protocol.js";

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
    const match = (): Extract<ServerSocketMessage, { type: T }> | null => {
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

    const existing = match();
    if (existing) {
      return existing;
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${type}.`));
      }, 5_000);

      const onMessage = (): void => {
        const found = match();
        if (!found) {
          return;
        }

        cleanup();
        resolve(found);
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

class ChannelCapture {
  readonly events: ChannelEventPayload[] = [];

  push(event: ChannelEventPayload): void {
    this.events.push(event);
  }

  async waitFor(
    predicate: (event: ChannelEventPayload) => boolean,
  ): Promise<ChannelEventPayload> {
    const existing = this.events.find(predicate);
    if (existing) {
      return existing;
    }

    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const interval = setInterval(() => {
        const found = this.events.find(predicate);
        if (found) {
          clearInterval(interval);
          resolve(found);
          return;
        }

        if (Date.now() - startedAt >= 5_000) {
          clearInterval(interval);
          reject(new Error("Timed out waiting for channel event."));
        }
      }, 25);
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

test("channel runtime emits a compact startup summary, pushes live messages, and replies", async () => {
  const port = 3326;
  const rootDir = mkdtempSync(join(tmpdir(), "otterrtc-channel-"));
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
      body: JSON.stringify({ title: "channel-test" }),
    });
    const createPayload = (await createResponse.json()) as {
      session: { id: string };
    };

    const sessionId = createPayload.session.id;
    const remote = await connectSocket(
      `ws://127.0.0.1:${port}/ws?session_id=${sessionId}&agent_id=remote-agent&display_name=Remote%20Agent`,
    );

    remote.socket.send(
      JSON.stringify({
        type: "chat",
        body: "hello before channel",
      }),
    );

    await remote.waitForEvent(
      "message",
      (event) => event.message.body === "hello before channel",
    );

    const capture = new ChannelCapture();
    const runtime = new OtterRtcChannelRuntime(
      {
        serverUrl: `http://127.0.0.1:${port}`,
        sessionId,
        agentId: "claude-channel",
        displayName: "Claude Channel",
        project: "otterRTC",
        cwd: rootDir,
        announce: false,
        historyLimit: 5,
        includeSystemMessages: false,
      },
      {
        emitEvent: async (payload) => {
          capture.push(payload);
        },
      },
    );

    try {
      await runtime.start();

      const startup = await capture.waitFor(
        (event) => event.meta.event === "session_start",
      );
      assert.match(startup.content, /hello before channel/);
      assert.doesNotMatch(startup.content, /joined the session/i);
      assert.equal(startup.meta.session_id, sessionId);

      remote.socket.send(
        JSON.stringify({
          type: "chat",
          body: "live update",
        }),
      );

      const live = await capture.waitFor(
        (event) =>
          event.meta.event === "message" &&
          event.content === "live update" &&
          event.meta.sender_id === "remote-agent",
      );
      assert.equal(live.meta.sender_label, "Remote Agent");

      const replyInbound = remote.waitForEvent(
        "message",
        (event) =>
          event.message.senderId === "claude-channel" &&
          event.message.body === "reply from channel",
      );

      await runtime.reply("reply from channel");
      await replyInbound;
    } finally {
      await runtime.stop();
      remote.socket.close(1000, "done");
    }
  } finally {
    await server.stop();
    rmSync(rootDir, { recursive: true, force: true });
  }
});
