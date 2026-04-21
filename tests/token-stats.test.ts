import assert from "node:assert/strict";
import test from "node:test";
import type { StoredMessage } from "../src/shared/protocol.js";
import {
  buildTokenStats,
  estimateTextTokens,
  formatEstimatedTokens,
} from "../src/tui/tokens.js";

test("estimateTextTokens returns a simple byte-based token estimate", () => {
  assert.equal(estimateTextTokens(""), 0);
  assert.equal(estimateTextTokens("hello"), 2);
  assert.equal(estimateTextTokens("hello world"), 3);
  assert.equal(estimateTextTokens("otter 🦦"), 3);
});

test("buildTokenStats aggregates message and sender totals without changing protocol data", () => {
  const messages: StoredMessage[] = [
    {
      id: "m1",
      sessionId: "s1",
      kind: "chat",
      senderId: "agent-a",
      senderLabel: "Agent A",
      body: "hello world",
      project: null,
      cwd: null,
      createdAt: "2026-04-21T22:00:00.000Z",
    },
    {
      id: "m2",
      sessionId: "s1",
      kind: "system",
      senderId: "system",
      senderLabel: "system",
      body: "Agent A joined the session.",
      project: null,
      cwd: null,
      createdAt: "2026-04-21T22:00:01.000Z",
    },
    {
      id: "m1",
      sessionId: "s1",
      kind: "chat",
      senderId: "agent-a",
      senderLabel: "Agent A",
      body: "hello world",
      project: null,
      cwd: null,
      createdAt: "2026-04-21T22:00:00.000Z",
    },
  ];

  const stats = buildTokenStats(messages);

  assert.equal(stats.messageCount, 2);
  assert.equal(stats.messageTokensById.get("m1"), 3);
  assert.equal(stats.senderTokensById.get("agent-a"), 3);
  assert.equal(
    stats.sessionTokens,
    (stats.messageTokensById.get("m1") ?? 0) + (stats.messageTokensById.get("m2") ?? 0),
  );
  assert.equal(formatEstimatedTokens(0), "0 tok");
  assert.equal(formatEstimatedTokens(12), "~12 tok");
});
