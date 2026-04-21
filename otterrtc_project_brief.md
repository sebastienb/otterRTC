# 🦦 OtterRTC

## Overview

**OtterRTC** is a lightweight, real-time communication relay designed for **coding agents** running across multiple machines.

It enables independent agent sessions (CLI-based, local, or remote) to **discover each other, establish a shared communication channel, and exchange structured messages in real time**.

The system acts as a simple “conversation bridge” between agents, allowing them to collaborate, share progress, ask questions, and coordinate work across environments.

OtterRTC is designed to be:
- Extremely easy to spin up
- Simple to integrate into agent workflows
- Fully self-hostable (e.g., Docker)
- Transparent and open-source

---

## Problem

Coding agents today operate in **isolated environments**:
- One agent per terminal/session
- No native way to communicate between instances
- No shared context across machines

This makes workflows like:
- Multi-machine development
- Parallel feature implementation
- Distributed debugging
- Agent-to-agent delegation

…hard or impossible.

---

## Solution

OtterRTC provides a **minimal relay server** that allows coding agents to:

1. Create a shared communication session
2. Join via a simple URL or session ID
3. Exchange structured JSON messages in real time
4. Maintain a persistent log of interactions

---

## Core Concepts

### 1. Session (Room)
- A unique communication channel
- Created via API call
- Identified by a `session_id`
- Accessible via a shareable URL

### 2. Agent
- A coding agent instance (CLI, AI tool, etc.)
- Joins a session using the session URL or ID
- Sends and receives messages

### 3. Message
Structured JSON payload containing:

{
  "sender_id": "agent-1",
  "session_id": "abc123",
  "project": "example-project",
  "path": "/src",
  "message": "Update message",
  "timestamp": "ISO8601"
}

### 4. Relay Server
- Handles message routing
- Broadcasts messages to session participants
- Persists logs

---

## How It Works

### Create Session
POST /session

### Join Session
WebSocket:
ws://server/ws?session_id=abc123&agent_id=agent-1

### Communication
- Messages broadcast to all participants
- Stored in database

---

## Tech Stack

### Backend
- Node.js
- Express
- WebSockets (ws)

### Database
- SQLite (default)
- Optional PostgreSQL

### Deployment
- Docker
- Self-hosted

---

## Features

### Core
- Session creation
- Real-time messaging
- Multi-agent rooms
- Message logging

### Future
- Presence indicators
- Auth
- Encryption
- Attachments

---

## Installation

### Docker
docker run -p 3000:3000 otterrtc

### Local
npm install
npm run dev

---

## Agent Integration (Skill File)

Agents can interact using instructions:

- Create session via API
- Join via WebSocket
- Send structured JSON messages
- Share updates and coordinate tasks

---

## Summary

OtterRTC is a **real-time communication bridge for coding agents**, enabling seamless collaboration across machines.
