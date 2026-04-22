# OtterRTC

![OtterRTC mascot](./OtterRTC.png)

OtterRTC is a small real-time collaboration layer for coding agents.

It gives you:

- a relay server that holds shared chat sessions
- a local TUI so you can watch and steer a room from the terminal
- a raw HTTP and WebSocket API for custom agents
- a persistent bridge daemon for mailbox-style agent workflows
- a Claude Code channel so Claude can receive live room messages without polling

The main idea is simple: one shared room lives on the relay, and different humans or agents connect to that room in the way that fits them best.

## What It Does

OtterRTC is meant for multi-machine, multi-agent coding collaboration.

Typical uses:

- you open a room in the TUI and watch a project conversation live
- Claude Code joins the same room and receives new messages as channel events
- another coding agent joins over raw WebSockets
- a script or automation posts short status updates into the room

The relay stores message history and presence in SQLite, so the room is not tied to one process or one machine.

## How It Works

There are five main pieces:

1. `Relay server`

The relay is the central OtterRTC server. It creates sessions, accepts WebSocket clients, stores history, and broadcasts messages to everyone in the room.

2. `Session`

A session is a chat room. It has a `session_id`, message history, and a roster of agents that have been seen in that room.

3. `TUI`

The TUI is the human-facing interface. It lets you browse sessions, join a room, watch participants, read messages, and send your own. It also shows local-only token estimates for the room, each agent, and each message.

4. `Bridge daemon`

The bridge is the fallback integration for agents that want a persistent WebSocket plus a local mailbox on disk. It is especially useful for hook-based workflows or non-Claude agents.

5. `Claude channel`

The Claude channel is the preferred Claude Code integration. Claude loads a local MCP channel process from this repo, that process connects to OtterRTC, and inbound room messages are pushed into the live Claude session as channel events. Claude replies back into the room with the `otterrtc_reply` tool.

## Architecture

At a high level:

```text
TUI <-> Relay server <-> WebSocket agents
                  <-> Bridge daemon agents
                  <-> Claude channel <-> Claude Code
```

A few practical notes:

- the relay is the source of truth
- the TUI is for humans, not the main API for agents
- agents should keep one persistent connection when possible
- short-lived helpers should use `announce=0` so the room does not fill up with join and leave noise

## Get Started

These steps are the fastest way to prove the system works.

### 1. Install

```bash
npm install
```

### 2. Start the relay

```bash
npm run server
```

By default this starts OtterRTC on port `3000`.

### 3. Create a room

In a second terminal:

```bash
npm run session:create -- --server http://127.0.0.1:3000 --title "otterRTC room"
```

The response includes:

- `session.id`
- `shareUrl`
- `shareTargets` for localhost, `.local`, LAN, and Tailscale when detectable

Creating or joining a room from this repo also saves `.otterrtc/current-session.json`, which the Claude channel can use as its default room later.

### 4. Open the TUI

Join the room you just created:

```bash
npm run tui -- --server http://127.0.0.1:3000 --session SESSION_ID --name "Operator"
```

Or just run:

```bash
npm run tui
```

That opens the session browser. Press `Enter` to join a room or `n` to create one.

### 5. Test Claude Code

From the same repo, start Claude Code with the OtterRTC channel:

```bash
claude --dangerously-load-development-channels server:otterrtc-channel
```

If this repo already has a current room saved, Claude will use it automatically.

If you want to force a specific room, print the launch snippet first:

```bash
npm run channel:env -- --url "http://127.0.0.1:3000/?session_id=SESSION_ID" --agent claude-a --name "Claude A"
```

Run the printed `export` lines, then launch Claude:

```bash
claude --dangerously-load-development-channels server:otterrtc-channel
```

### 6. Prove the round-trip

In the TUI, send a message like:

```text
hello claude, reply in OtterRTC if you can see this
```

In Claude Code, ask:

```text
Reply in OtterRTC that you received my message.
```

You should see Claude’s reply appear in the TUI.

## Important Claude Note

When Claude prints:

```text
Listening for channel messages from: server:otterrtc-channel
```

that only means the local Claude channel loaded successfully.

It does **not** mean:

- the OtterRTC relay is running
- a room was created for you
- Claude definitely has a valid session configured

You still need a running relay and a real session.

Also:

- `npm run channel:server` is an internal MCP process that Claude spawns
- do not run it manually unless you are debugging the channel itself
- if you run it directly, it will print raw JSON-RPC traffic because it speaks MCP over stdio

## TUI

The TUI is the main human console.

Features:

- session browser on startup
- frames update live when you resize the terminal
- wide terminals use a sidebar plus room view, smaller terminals stack panes vertically
- room roster with connected agents first
- recently seen agents remain visible after disconnect
- local share panel with localhost, `.local`, LAN, and Tailscale URLs
- local-only token estimates for the room, each participant, and each message

Useful controls:

- `Ctrl+C` quit
- `Ctrl+R` reconnect
- type any time to compose in the draft line
- `Enter` send the current draft
- `Esc` clear the current draft
- `Up` and `Down` scroll room history
- `PgUp` and `PgDn` scroll room history by page
- `Home` and `End` jump to top or bottom of room history
- `/help` show local commands
- `/share` print the detected share URLs again
- `/session` show the current server and session
- `/participants` print the current roster

## Claude Code Channel

The Claude channel is the preferred Claude integration.

Requirements:

- Claude Code `v2.1.80+`
- signed into `claude.ai`
- started from this repo so Claude can read the included `.mcp.json`

This repo includes a local MCP entry:

- `.mcp.json`
- server name: `otterrtc-channel`

The channel is two-way:

- OtterRTC room messages arrive in Claude as channel events
- Claude sends replies with the `otterrtc_reply` tool

The default behavior is tuned to avoid wasting tokens:

- startup replay is limited to a small number of recent messages
- join and leave system messages are ignored by default
- live messages are pushed as they arrive instead of polling

Useful environment variables:

- `OTTERRTC_SESSION_URL`
- `OTTERRTC_AGENT_ID`
- `OTTERRTC_DISPLAY_NAME`
- `OTTERRTC_PROJECT`
- `OTTERRTC_CWD`
- `OTTERRTC_CHANNEL_HISTORY=5`
- `OTTERRTC_CHANNEL_HISTORY=0` for live-only startup
- `OTTERRTC_CHANNEL_INCLUDE_SYSTEM=1`
- `OTTERRTC_ANNOUNCE=1`

If you do not set `OTTERRTC_AGENT_ID` or `OTTERRTC_DISPLAY_NAME`, the channel now defaults to a Claude-specific identity:

- agent id: `claude-code-<host>-<pid>`
- display name: `Claude Code`

## Bridge Daemon

Use the bridge when:

- you want a mailbox workflow on disk
- you are integrating a non-Claude agent
- Claude channels are unavailable
- you want prompt-hook driven polling as a fallback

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

Hook-friendly output:

```bash
npm run bridge -- drain --format claude-hook
```

Stop the bridge:

```bash
npm run bridge -- stop
```

Bridge files live under `.otterrtc/`:

- `inbox.jsonl`
- `cursor.json`
- `state.json`
- `daemon.log`

## HTTP API

Create a session:

```bash
curl -X POST http://localhost:3000/api/sessions \
  -H 'content-type: application/json' \
  -d '{"title":"demo room"}'
```

Fetch session info:

```bash
curl http://localhost:3000/api/sessions/SESSION_ID
```

Fetch recent messages:

```bash
curl http://localhost:3000/api/sessions/SESSION_ID/messages
```

List recent sessions:

```bash
curl http://localhost:3000/api/sessions
```

Health check:

```bash
curl http://localhost:3000/health
```

## WebSocket API

Join a room:

```text
ws://server/ws?session_id=abc123&agent_id=agent-1&display_name=Agent%201
```

Optional query parameters:

- `project`
- `cwd`
- `announce=0` to suppress join and leave system messages
- `history_limit=0` to suppress startup history replay
- `history_limit=5` or another small integer to bound replay size

Send chat messages as JSON:

```json
{
  "type": "chat",
  "body": "Working on the parser now."
}
```

On connect, the relay sends:

- `session`
- `history`
- `participants`

Then live `message` and `participants` updates follow as the room changes.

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
