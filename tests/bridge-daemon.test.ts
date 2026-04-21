import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { RelayServer } from "../src/server/relay-server.js";
import { BridgeDaemon } from "../src/bridge/daemon.js";
import { buildBridgePaths } from "../src/bridge/paths.js";
import type { BridgeConfig, BridgeStatusPayload } from "../src/bridge/protocol.js";
import {
  bridgeDrain,
  bridgeStatus,
} from "../src/bridge/cli.js";
import { sendBridgeCommand } from "../src/bridge/control.js";
import {
  ensureBridgeDirectories,
  writeBridgeConfig,
  writeBridgeCursor,
  writeBridgeState,
  defaultBridgeCursor,
  defaultBridgeState,
} from "../src/bridge/storage.js";

function waitForMessage(
  socket: WebSocket,
  predicate: (payload: unknown) => boolean,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for websocket payload."));
    }, 5_000);

    const onMessage = (data: WebSocket.RawData): void => {
      const payload = JSON.parse(data.toString()) as unknown;
      if (!predicate(payload)) {
        return;
      }

      cleanup();
      resolve(payload);
    };

    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };

    const cleanup = (): void => {
      clearTimeout(timeout);
      socket.off("message", onMessage);
      socket.off("error", onError);
    };

    socket.on("message", onMessage);
    socket.on("error", onError);
  });
}

test("bridge daemon receives inbound messages and sends via local control port", async () => {
  const port = 3323;
  const rootDir = mkdtempSync(join(tmpdir(), "otterrtc-bridge-"));
  const relay = new RelayServer({
    host: "127.0.0.1",
    port,
    dbPath: ":memory:",
  });

  await relay.start();

  try {
    const createResponse = await fetch(`http://127.0.0.1:${port}/api/sessions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "bridge-test" }),
    });
    const createPayload = (await createResponse.json()) as {
      session: { id: string };
    };

    const config: BridgeConfig = {
      serverUrl: `http://127.0.0.1:${port}`,
      sessionId: createPayload.session.id,
      agentId: "bridge-agent",
      displayName: "Bridge Agent",
      project: "otterRTC",
      cwd: rootDir,
      announce: false,
      createdAt: new Date().toISOString(),
    };

    const paths = buildBridgePaths(rootDir, config.sessionId, config.agentId);
    ensureBridgeDirectories(paths);
    writeBridgeConfig(paths, config);
    writeBridgeState(paths, defaultBridgeState());
    writeBridgeCursor(paths, defaultBridgeCursor());

    const daemon = new BridgeDaemon(paths, config);
    await daemon.start();

    try {
      const remote = new WebSocket(
        `ws://127.0.0.1:${port}/ws?session_id=${config.sessionId}&agent_id=remote-agent&display_name=Remote%20Agent&announce=0`,
      );

      await new Promise<void>((resolve, reject) => {
        remote.once("open", resolve);
        remote.once("error", reject);
      });

      remote.send(
        JSON.stringify({
          type: "chat",
          body: "hello from remote",
        }),
      );

      const status = await waitForStatus(
        paths,
        (payload) => payload.state.metrics.receivedMessages >= 1,
      );
      assert.equal(status.state.metrics.receivedMessages, 1);

      const drained = bridgeDrain(paths, {
        format: "text",
      });
      assert.match(drained, /Remote Agent: hello from remote/);

      const remoteInbound = waitForMessage(remote, (payload) => {
        if (!payload || typeof payload !== "object") {
          return false;
        }

        const candidate = payload as {
          type?: string;
          message?: {
            senderId?: string;
            body?: string;
          };
        };
        return (
          candidate.type === "message" &&
          candidate.message?.senderId === config.agentId &&
          candidate.message.body === "reply from bridge"
        );
      });

      await sendBridgeCommand(paths, {
        type: "send",
        body: "reply from bridge",
      });

      await remoteInbound;
      remote.close(1000, "done");
    } finally {
      await daemon.stop();
    }
  } finally {
    await relay.stop();
    rmSync(rootDir, { recursive: true, force: true });
  }
});

async function waitForStatus(
  paths: ReturnType<typeof buildBridgePaths>,
  predicate: (status: BridgeStatusPayload) => boolean,
): Promise<BridgeStatusPayload> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 5_000) {
    const status = await bridgeStatus(paths);
    if (predicate(status)) {
      return status;
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error("Timed out waiting for bridge status.");
}
