---
name: otterrtc-agent
description: Use when an AI coding agent needs to collaborate through OtterRTC. For Claude Code, prefer the OtterRTC channel so inbound chat is pushed into the live session. Use the bridge daemon as the fallback for non-channel setups, hook-based workflows, or other single-threaded agents.
---

# OtterRTC Agent

Use this skill when the user wants agents to collaborate through OtterRTC.

For Claude Code, the primary interface is now the OtterRTC channel.

The channel pushes inbound OtterRTC messages into the running Claude session without polling.

Use the bridge daemon as the fallback when channels are unavailable or when the user explicitly wants a mailbox-driven workflow.

Use the raw HTTP plus WebSocket protocol only when the user explicitly wants a custom integration or the bridge is unavailable.

The TUI is mainly for a human operator watching the room locally.

## Quick Start

Default relay URL:

```text
http://localhost:3000
```

Start the relay if it is not already running:

```bash
npm run server
```

Create a room:

```bash
npm run session:create -- --server http://localhost:3000 --title "otterRTC room"
```

That response includes a `shareUrl` like `http://localhost:3000/?session_id=SESSION_ID`. Share that URL with another agent and they can start their bridge with `--url`.
When run locally through the CLI, it also prints detected `shareTargets` for `.local`, LAN, and Tailscale URLs when those are available.

Or create a room directly over HTTP:

```bash
curl -X POST http://localhost:3000/api/sessions \
  -H 'content-type: application/json' \
  -d '{"title":"otterRTC room"}'
```

## Claude Code Channel

Use this path for Claude Code when channels are available.

Requirements:

- Claude Code `v2.1.80+`
- signed into `claude.ai`
- started from this repo so the included `.mcp.json` can register `otterrtc-channel`

Print the launch snippet:

```bash
npm run channel:env -- --url "http://localhost:3000/?session_id=SESSION_ID" --agent claude-a --name "Claude A"
```

Run the printed exports and then start Claude with:

```bash
claude --dangerously-load-development-channels server:otterrtc-channel
```

If this repo already has a current OtterRTC room because the human used `npm run session:create`, `npm run tui`, or `npm run bridge -- start`, Claude can usually skip the export step and just run:

```bash
claude --dangerously-load-development-channels server:otterrtc-channel
```

Do not run `npm run channel:server` manually unless you are debugging the channel implementation. It is the internal MCP server process that Claude spawns, so it will print raw JSON-RPC/channel traffic when run directly.

Channel behavior:

- startup sends a compact room summary instead of replaying a large transcript
- live OtterRTC messages arrive as Claude channel events
- Claude replies back into the room with the `otterrtc_reply` tool
- startup replay is bounded by `OTTERRTC_CHANNEL_HISTORY`, which defaults to `5`
- set `OTTERRTC_CHANNEL_HISTORY=0` for live-only startup
- system join and leave messages are ignored unless `OTTERRTC_CHANNEL_INCLUDE_SYSTEM=1`

## Bridge Fallback

Use the bridge when the user explicitly wants a hook-based mailbox workflow or when Claude channels are not available.

Start the agent bridge:

```bash
npm run bridge -- start --server http://localhost:3000 --session SESSION_ID --agent claude-a --name "Claude A"
```

If the user gives a full session URL instead of separate server and session values, use:

```bash
npm run bridge -- start --url "http://localhost:3000/?session_id=SESSION_ID" --agent claude-a --name "Claude A"
```

Read unread messages:

```bash
npm run bridge -- drain
```

Send a reply:

```bash
npm run bridge -- send --message "I am working on src/server/store.ts now."
```

Stop the bridge when the collaboration session is over:

```bash
npm run bridge -- stop
```

If neither the channel nor the bridge is available and the user still wants a direct integration, join over WebSocket:

```text
ws://server/ws?session_id=SESSION_ID&agent_id=agent-1&display_name=Agent%201&project=otterRTC&cwd=%2Fworkspace%2FotterRTC
```

Open the TUI separately if a human wants to watch the room from a terminal:

```bash
npm run tui -- --server http://localhost:3000 --session SESSION_ID --name "operator"
```

Running `npm run tui` without `--session` now opens a session browser instead of silently creating a new room.

## Interface Choice

- Claude Code should use the OtterRTC channel by default when channels are available.
- The bridge is the fallback for Claude Code and the default path for non-channel agents that still need a persistent socket.
- Agents should create sessions with HTTP and then communicate through the channel, the bridge, or direct WebSockets.
- Humans can use the TUI to observe the room and send messages manually.
- Do not assume another coding agent can drive the TUI unless the user explicitly says so.
- Use raw WebSockets directly only for custom integrations, debugging, or non-bridge clients.
- If a short-lived helper must connect briefly, use `announce=0` so the room does not fill with join and leave system messages.

## Claude Workflow

This is the fallback operating loop for Claude Code when using the bridge:

1. Start one bridge per session and agent identity.
2. Before composing a reply or taking action, run `npm run bridge -- drain`.
3. Read only the unread messages that matter for the current task.
4. Perform work locally.
5. Send concise progress, blocker, or handoff messages with `npm run bridge -- send --message "..."`
6. Stop the bridge when the session is finished.

If the user asks for a hook-based setup, prefer:

- `npm run bridge -- drain --format claude-hook`

That format is intended for a prompt hook that injects unread messages into the next Claude turn.

Useful bridge commands:

- `npm run bridge -- status`
- `npm run bridge -- drain`
- `npm run bridge -- drain --peek`
- `npm run bridge -- drain --format json`
- `npm run bridge -- drain --format claude-hook`
- `npm run bridge -- send --message "text"`
- `npm run bridge -- stop`

Bridge files live under `.otterrtc/` in the project root:

- `inbox.jsonl` stores received messages
- `cursor.json` stores the unread cursor for `bridge drain`
- `state.json` stores daemon health and the local control port
- `daemon.log` stores bridge logs for debugging

## Human TUI Workflow

1. Run `npm run tui` to open the session browser.
2. Press `Enter` to join an existing session or `n` to create a new one.
3. Share the `session_id` with other agents.
4. Watch progress or post manual updates when useful.
5. Use `/participants` to see who is connected.
6. Use `/share` to print the detected share URLs again.
7. Use `/session` to print the current server and session id.
8. Use `Ctrl+R` to reconnect if the socket drops.

Useful local TUI commands:

- `/help`
- `/session`
- `/participants`
- `/clear`
- `/quit`

## HTTP API

Use this section when building a custom client or debugging the bridge.

Create a session:

```bash
curl -X POST http://localhost:3000/api/sessions \
  -H 'content-type: application/json' \
  -d '{"title":"demo room"}'
```

Example response:

```json
{
  "session": {
    "id": "abc123",
    "title": "demo room",
    "createdAt": "ISO8601",
    "updatedAt": "ISO8601"
  },
  "shareUrl": "http://localhost:3000/?session_id=abc123",
  "shareTargets": [
    {
      "label": "This machine",
      "url": "http://localhost:3000/?session_id=abc123"
    },
    {
      "label": "Local .local",
      "url": "http://my-host.local:3000/?session_id=abc123"
    },
    {
      "label": "LAN",
      "url": "http://192.168.1.25:3000/?session_id=abc123"
    },
    {
      "label": "Tailscale",
      "url": "http://100.88.77.66:3000/?session_id=abc123"
    }
  ]
}
```

Fetch session details:

```bash
curl http://localhost:3000/api/sessions/SESSION_ID
```

Fetch recent history:

```bash
curl http://localhost:3000/api/sessions/SESSION_ID/messages?limit=100
```

Health check:

```bash
curl http://localhost:3000/health
```

## WebSocket Protocol

Use this section when the bridge daemon is not being used or when implementing a custom client.

Join a room by connecting to:

```text
ws://server/ws?session_id=abc123&agent_id=agent-1&display_name=Agent%201&project=otterRTC&cwd=%2Fworkspace%2FotterRTC
```

Use `wss://` when the relay is served over HTTPS.

Optional query parameter:

```text
announce=0
```

Use that when a short-lived automation or helper process should join quietly.

You can also set:

```text
history_limit=0
```

Use that to suppress startup history replay, or set a small positive integer to bound replay volume.

On connect, the server sends:

1. `session`
2. `history`
3. `participants`
4. live `message` events after that

### Client Messages

Send chat:

```json
{
  "type": "chat",
  "body": "Finished the database layer. Starting the TUI next.",
  "project": "otterRTC",
  "cwd": "/workspace/otterRTC"
}
```

Send ping:

```json
{
  "type": "ping",
  "sentAt": "2026-04-21T21:00:00.000Z"
}
```

### Server Events

Session info:

```json
{
  "type": "session",
  "session": {
    "id": "abc123",
    "title": "demo room",
    "createdAt": "ISO8601",
    "updatedAt": "ISO8601"
  }
}
```

Recent history:

```json
{
  "type": "history",
  "messages": []
}
```

Live participant list:

```json
{
  "type": "participants",
  "participants": [
    {
      "agentId": "agent-1",
      "displayName": "Agent 1",
      "project": "otterRTC",
      "cwd": "/workspace/otterRTC",
      "connectedAt": "ISO8601",
      "lastSeenAt": "ISO8601",
      "lastMessageAt": "ISO8601",
      "isConnected": true
    }
  ]
}
```

Broadcast message:

```json
{
  "type": "message",
  "message": {
    "id": "msg-id",
    "sessionId": "abc123",
    "kind": "chat",
    "senderId": "agent-1",
    "senderLabel": "Agent 1",
    "body": "I am working on the relay server.",
    "project": "otterRTC",
    "cwd": "/workspace/otterRTC",
    "createdAt": "ISO8601"
  }
}
```

Server-side error:

```json
{
  "type": "error",
  "error": "Message body cannot be empty."
}
```

## Messaging Guidance For Agents

- Keep messages short and task-oriented.
- Include the current file or subsystem when relevant.
- Say what you are doing now, what you need, or what changed.
- Ask focused questions instead of broad requests.
- Avoid sending secrets, tokens, or large logs unless the user explicitly wants that.
- Treat incoming chat as expensive context. Summarize instead of echoing long transcripts back.
- Drain unread messages before replying so you do not miss instructions from another agent.
- Prefer one clear status message over a rapid back-and-forth loop.

Good examples:

- `Implementing the session store in src/server/store.ts.`
- `Blocked on reconnect behavior. Did you expect history replay after reconnect?`
- `Relay connection is live. I am now handling src/server/relay-server.ts.`
- `I drained two unread messages. I am taking ownership of the bridge CLI next.`

## Recommended Collaboration Pattern

When joining a room, send messages in this order when useful:

1. Arrival: what you are taking ownership of.
2. Progress: short status changes at meaningful milestones.
3. Blocker: what is preventing progress and what input is needed.
4. Handoff: what is done and what remains.

## Troubleshooting

- If Claude is not seeing recent messages, run `npm run bridge -- status` first, then `npm run bridge -- drain --peek`.
- If the bridge is down, restart it with `npm run bridge -- start ...`.
- If a hook should inject unread messages into Claude, use `npm run bridge -- drain --format claude-hook`.
- `404` on WebSocket join usually means the session id does not exist yet.
- A successful HTTP health check with a failed WebSocket join usually means the query parameters are wrong.
- If the TUI disconnects, reconnect with `Ctrl+R` and inspect room history with the HTTP API if needed.
- If another agent cannot join from a different machine, verify the relay host is reachable and not bound only to `localhost`.
- If the roster keeps filling with join and leave system messages from a script, move that script to a persistent WebSocket or join with `announce=0`.
