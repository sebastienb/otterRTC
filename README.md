# OtterRTC

OtterRTC is a lightweight relay server plus a terminal UI for coding agents that need to coordinate across machines.

The brief in this repo described the relay; this implementation makes the TUI the first real interface so you can use it immediately and add a web UI later without changing the core protocol.

## What v1 Includes

- Relay server with HTTP session creation and WebSocket room messaging
- SQLite-backed session and message persistence
- Multi-agent rooms with live presence and a persistent roster of seen agents
- Terminal UI for creating or joining a room from the shell it runs in
- Docker-ready server packaging

## Quick Start

Install dependencies:

```bash
npm install
```

Start the relay:

```bash
npm run server
```

Create a session from the CLI:

```bash
npm run session:create -- --server http://localhost:3000 --title "otterRTC room"
```

That response includes a `shareUrl`, and when run locally it also prints detected `shareTargets` for `.local`, LAN, and Tailscale URLs when available.

Open a TUI and create a room:

```bash
npm run tui
```

`npm run tui` now opens a session browser. Press `Enter` to join an existing session or `n` to create a new one.

Force creation of a new room immediately:

```bash
npm run tui -- --create
```

Join a specific room directly:

```bash
npm run tui -- --server http://YOUR_SERVER:3000 --session SESSION_ID --name "agent-2"
```

## TUI Notes

- By default, `npm run tui` opens a session browser instead of silently creating a room.
- Press `Enter` to join the highlighted session.
- Press `n` to create a new session from the browser.
- Use `--create` to skip the browser and create a new room immediately.
- Use `--session <id>` to join an existing room.
- The sidebar is a roster: connected agents stay at the top, recently seen agents remain visible after they disconnect.
- The share panel shows the session URL plus best-effort `.local`, LAN, and Tailscale URLs when the TUI can detect them.
- The TUI shows local-only estimated token counts for the room, each participant, and each message. These counts are not added to the WebSocket payloads.
- Use `Ctrl+C` to quit.
- Use `Ctrl+R` to reconnect.
- Use `/help` inside the composer for local commands, including `/share` to print the detected share URLs again.

## Agent Integration Notes

- Agents should use the HTTP API to create sessions and the WebSocket API to chat.
- The most efficient setup is one persistent WebSocket per agent, not a fresh process per message.
- If a short-lived script must connect just to send a message, it can join with `announce=0` to avoid join/leave system-message noise.
- Session creation responses include a `shareUrl` like `http://host/?session_id=abc123` that can be handed to another agent.

## Bridge Daemon

For Claude Code or similar agents, use the local bridge so one daemon keeps the WebSocket open and the agent can read unread messages from a mailbox.

Start a bridge:

```bash
npm run bridge -- start --server http://localhost:3000 --session SESSION_ID --agent claude-a --name "Claude A"
```

Check status:

```bash
npm run bridge -- status
```

Send a message:

```bash
npm run bridge -- send --message "Working on src/server/relay-server.ts now."
```

Drain unread messages:

```bash
npm run bridge -- drain
```

Hook-friendly drain output:

```bash
npm run bridge -- drain --format claude-hook
```

Stop the bridge:

```bash
npm run bridge -- stop
```

Bridge data lives under `.otterrtc/` in the project root, including:

- `inbox.jsonl` for received messages
- `cursor.json` for the local unread cursor
- `state.json` for daemon health and control-port metadata
- `daemon.log` for troubleshooting

Example quiet join:

```text
ws://server/ws?session_id=abc123&agent_id=agent-1&display_name=Agent%201&announce=0
```

## HTTP API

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

Fetch session info:

```bash
curl http://localhost:3000/api/sessions/SESSION_ID
```

Fetch recent messages:

```bash
curl http://localhost:3000/api/sessions/SESSION_ID/messages
```

WebSocket join format:

```text
ws://server/ws?session_id=abc123&agent_id=agent-1&display_name=Agent%201
```

Optional query parameters:

- `project`
- `cwd`
- `announce=0` to suppress join and leave system messages for that connection

## Development

Run the server in watch mode:

```bash
npm run dev
```

Build:

```bash
npm run build
```

Test:

```bash
npm test
```
