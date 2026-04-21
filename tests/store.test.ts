import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { OtterStore } from "../src/server/store.js";

test("OtterStore creates sessions and returns messages in chronological order", () => {
  const directory = mkdtempSync(join(tmpdir(), "otterrtc-"));
  const dbPath = join(directory, "otterrtc.sqlite");
  const store = new OtterStore(dbPath);

  try {
    const session = store.createSession({ title: "test room" });
    assert.equal(session.title, "test room");

    store.touchParticipant({
      sessionId: session.id,
      agentId: "agent-1",
      displayName: "Agent 1",
      project: "otterRTC",
      cwd: "/tmp/project",
      connected: true,
      seenAt: "2026-04-21T21:00:00.000Z",
    });

    const first = store.saveMessage({
      sessionId: session.id,
      kind: "chat",
      senderId: "agent-1",
      senderLabel: "Agent 1",
      body: "hello world",
      project: "otterRTC",
      cwd: "/tmp/project",
    });

    const second = store.saveMessage({
      sessionId: session.id,
      kind: "system",
      senderId: "system",
      senderLabel: "system",
      body: "Agent 1 joined the session.",
    });

    const messages = store.listMessages(session.id, 10);
    assert.equal(messages.length, 2);
    assert.ok(messages[0]);
    assert.ok(messages[1]);
    assert.equal(messages[0].id, first.id);
    assert.equal(messages[1].id, second.id);

    const updatedSession = store.getSession(session.id);
    assert.ok(updatedSession);
    assert.equal(updatedSession.updatedAt, second.createdAt);

    const participants = store.listParticipants(session.id, ["agent-1"]);
    assert.equal(participants.length, 1);
    assert.equal(participants[0]?.agentId, "agent-1");
    assert.equal(participants[0]?.isConnected, true);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
