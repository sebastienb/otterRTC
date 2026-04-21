import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type MessageKind,
  type ParticipantSummary,
  type SessionRecord,
  type StoredMessage,
} from "../shared/protocol.js";
import { generateEntityId, generateSessionId, nowIso } from "../shared/ids.js";

interface SessionRow {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  session_id: string;
  kind: MessageKind;
  sender_id: string;
  sender_label: string;
  body: string;
  project: string | null;
  cwd: string | null;
  created_at: string;
}

interface SessionAgentRow {
  session_id: string;
  agent_id: string;
  display_name: string;
  project: string | null;
  cwd: string | null;
  first_seen_at: string;
  last_seen_at: string;
  last_connected_at: string | null;
  last_message_at: string | null;
}

export interface CreateSessionOptions {
  id?: string;
  title?: string | null;
}

export interface CreateStoredMessageOptions {
  sessionId: string;
  kind: MessageKind;
  senderId: string;
  senderLabel: string;
  body: string;
  project?: string | null;
  cwd?: string | null;
}

export interface TouchParticipantOptions {
  sessionId: string;
  agentId: string;
  displayName: string;
  project?: string | null;
  cwd?: string | null;
  seenAt?: string;
  connected?: boolean;
  messaged?: boolean;
}

function toSessionRecord(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toStoredMessage(row: MessageRow): StoredMessage {
  return {
    id: row.id,
    sessionId: row.session_id,
    kind: row.kind,
    senderId: row.sender_id,
    senderLabel: row.sender_label,
    body: row.body,
    project: row.project,
    cwd: row.cwd,
    createdAt: row.created_at,
  };
}

function toParticipantSummary(
  row: SessionAgentRow,
  connectedAgentIds: Set<string>,
): ParticipantSummary {
  return {
    agentId: row.agent_id,
    displayName: row.display_name,
    project: row.project,
    cwd: row.cwd,
    connectedAt: row.last_connected_at,
    lastSeenAt: row.last_seen_at,
    lastMessageAt: row.last_message_at,
    isConnected: connectedAgentIds.has(row.agent_id),
  };
}

export class OtterStore {
  private readonly db: DatabaseSync;

  constructor(private readonly dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('chat', 'system')),
        sender_id TEXT NOT NULL,
        sender_label TEXT NOT NULL,
        body TEXT NOT NULL,
        project TEXT,
        cwd TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_session_created_at
        ON messages(session_id, created_at);

      CREATE TABLE IF NOT EXISTS session_agents (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        project TEXT,
        cwd TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        last_connected_at TEXT,
        last_message_at TEXT,
        PRIMARY KEY (session_id, agent_id)
      );

      CREATE INDEX IF NOT EXISTS idx_session_agents_session_last_seen
        ON session_agents(session_id, last_seen_at DESC);
    `);
  }

  close(): void {
    this.db.close();
  }

  createSession(options: CreateSessionOptions = {}): SessionRecord {
    const id = options.id ?? generateSessionId();
    const now = nowIso();

    this.db
      .prepare(`
        INSERT INTO sessions (id, title, created_at, updated_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(id, options.title ?? null, now, now);

    return this.getSession(id)!;
  }

  getSession(sessionId: string): SessionRecord | null {
    const row = this.db
      .prepare(`
        SELECT id, title, created_at, updated_at
        FROM sessions
        WHERE id = ?
      `)
      .get(sessionId) as SessionRow | undefined;

    return row ? toSessionRecord(row) : null;
  }

  listSessions(limit: number): SessionRecord[] {
    const rows = this.db
      .prepare(`
        SELECT id, title, created_at, updated_at
        FROM sessions
        ORDER BY updated_at DESC, created_at DESC
        LIMIT ?
      `)
      .all(limit) as unknown as SessionRow[];

    return rows.map(toSessionRecord);
  }

  listMessages(sessionId: string, limit: number): StoredMessage[] {
    const rows = this.db
      .prepare(`
        SELECT id, session_id, kind, sender_id, sender_label, body, project, cwd, created_at
        FROM messages
        WHERE session_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `)
      .all(sessionId, limit) as unknown as MessageRow[];

    return rows.reverse().map(toStoredMessage);
  }

  touchParticipant(options: TouchParticipantOptions): void {
    if (!this.getSession(options.sessionId)) {
      throw new Error(`Unknown session "${options.sessionId}".`);
    }

    const seenAt = options.seenAt ?? nowIso();
    const connectedAt = options.connected ? seenAt : null;
    const messageAt = options.messaged ? seenAt : null;

    this.db
      .prepare(`
        INSERT INTO session_agents (
          session_id,
          agent_id,
          display_name,
          project,
          cwd,
          first_seen_at,
          last_seen_at,
          last_connected_at,
          last_message_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, agent_id) DO UPDATE SET
          display_name = excluded.display_name,
          project = COALESCE(excluded.project, session_agents.project),
          cwd = COALESCE(excluded.cwd, session_agents.cwd),
          last_seen_at = excluded.last_seen_at,
          last_connected_at = COALESCE(excluded.last_connected_at, session_agents.last_connected_at),
          last_message_at = COALESCE(excluded.last_message_at, session_agents.last_message_at)
      `)
      .run(
        options.sessionId,
        options.agentId,
        options.displayName,
        options.project ?? null,
        options.cwd ?? null,
        seenAt,
        seenAt,
        connectedAt,
        messageAt,
      );
  }

  listParticipants(
    sessionId: string,
    connectedAgentIds: Iterable<string>,
  ): ParticipantSummary[] {
    const connectedSet = new Set(connectedAgentIds);
    const rows = this.db
      .prepare(`
        SELECT
          session_id,
          agent_id,
          display_name,
          project,
          cwd,
          first_seen_at,
          last_seen_at,
          last_connected_at,
          last_message_at
        FROM session_agents
        WHERE session_id = ?
      `)
      .all(sessionId) as unknown as SessionAgentRow[];

    return rows
      .map((row) => toParticipantSummary(row, connectedSet))
      .sort((left, right) => {
        if (left.isConnected !== right.isConnected) {
          return left.isConnected ? -1 : 1;
        }

        if (left.lastSeenAt !== right.lastSeenAt) {
          return right.lastSeenAt.localeCompare(left.lastSeenAt);
        }

        return left.displayName.localeCompare(right.displayName);
      });
  }

  saveMessage(options: CreateStoredMessageOptions): StoredMessage {
    if (!this.getSession(options.sessionId)) {
      throw new Error(`Unknown session "${options.sessionId}".`);
    }

    const id = generateEntityId();
    const createdAt = nowIso();

    this.db
      .prepare(`
        INSERT INTO messages (
          id, session_id, kind, sender_id, sender_label, body, project, cwd, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        options.sessionId,
        options.kind,
        options.senderId,
        options.senderLabel,
        options.body,
        options.project ?? null,
        options.cwd ?? null,
        createdAt,
      );

    this.db
      .prepare(`
        UPDATE sessions
        SET updated_at = ?
        WHERE id = ?
      `)
      .run(createdAt, options.sessionId);

    return {
      id,
      sessionId: options.sessionId,
      kind: options.kind,
      senderId: options.senderId,
      senderLabel: options.senderLabel,
      body: options.body,
      project: options.project ?? null,
      cwd: options.cwd ?? null,
      createdAt,
    };
  }
}
