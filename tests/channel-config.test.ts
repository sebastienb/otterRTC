import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveChannelConfig } from "../src/channel/config.js";
import { writeCurrentSession } from "../src/shared/current-session.js";

test("resolveChannelConfig falls back to the repo current session when no env is provided", () => {
  const rootDir = mkdtempSync(join(tmpdir(), "otterrtc-channel-config-"));

  try {
    writeCurrentSession(rootDir, {
      serverUrl: "http://127.0.0.1:3000",
      sessionId: "session-123",
      shareUrl: "http://127.0.0.1:3000/?session_id=session-123",
      title: "test room",
    });

    const config = resolveChannelConfig(
      {
        cwd: rootDir,
        agentId: "claude-a",
        displayName: "Claude A",
      },
      {},
    );

    assert.equal(config.serverUrl, "http://127.0.0.1:3000");
    assert.equal(config.sessionId, "session-123");
    assert.equal(config.agentId, "claude-a");
    assert.equal(config.displayName, "Claude A");
    assert.equal(config.cwd, rootDir);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test("resolveChannelConfig uses a Claude-specific default identity", () => {
  const rootDir = mkdtempSync(join(tmpdir(), "otterrtc-channel-config-default-"));

  try {
    writeCurrentSession(rootDir, {
      serverUrl: "http://127.0.0.1:3000",
      sessionId: "session-456",
      shareUrl: "http://127.0.0.1:3000/?session_id=session-456",
      title: "default identity room",
    });

    const config = resolveChannelConfig(
      {
        cwd: rootDir,
      },
      {},
    );

    assert.match(config.agentId, /^claude-code-/);
    assert.equal(config.displayName, "Claude Code");
    assert.equal(config.sessionId, "session-456");
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
