import blessed from "blessed";
import type { Widgets } from "blessed";
import type {
  ParticipantSummary,
  SessionRecord,
  StoredMessage,
} from "../shared/protocol.js";
import { writeCurrentSession } from "../shared/current-session.js";
import { detectShareTargets, type ShareTarget } from "../shared/share-targets.js";
import { buildSessionShareUrl } from "../shared/urls.js";
import { RelayClient, type RelayClientOptions } from "./client.js";
import { buildTokenStats, formatEstimatedTokens } from "./tokens.js";

export interface TuiAppOptions extends RelayClientOptions {
  createdSession?: boolean;
  shareUrl?: string;
}

function escapeTags(value: string): string {
  return value.replace(/[{}]/g, "\\$&");
}

function formatTime(isoTimestamp: string): string {
  return new Date(isoTimestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export class OtterTuiApp {
  private readonly screen = blessed.screen({
    smartCSR: true,
    fullUnicode: false,
    title: "OtterRTC",
  });

  private readonly header = blessed.box({
    top: 0,
    left: 0,
    right: 0,
    height: 3,
    border: "line",
    tags: true,
    padding: {
      left: 1,
      right: 1,
    },
  });

  private readonly shareBox = blessed.box({
    label: " Share ",
    top: 3,
    left: 0,
    right: 0,
    height: 6,
    border: "line",
    tags: true,
    padding: {
      left: 1,
      right: 1,
    },
  });

  private readonly participants = blessed.list({
    label: " Agents ",
    top: 6,
    left: 0,
    width: 36,
    bottom: 4,
    border: "line",
    keys: true,
    mouse: true,
    tags: true,
    style: {
      selected: {
        bg: "blue",
      },
    },
  });

  private readonly messages = blessed.log({
    label: " Room ",
    top: 6,
    left: 36,
    right: 0,
    bottom: 4,
    border: "line",
    tags: true,
    keys: true,
    mouse: true,
    scrollback: 2_000,
    alwaysScroll: true,
    scrollbar: {
      ch: " ",
    },
    padding: {
      left: 1,
      right: 1,
    },
  });

  private readonly status = blessed.box({
    left: 0,
    right: 0,
    bottom: 3,
    height: 1,
    tags: true,
    padding: {
      left: 1,
      right: 1,
    },
  });

  private readonly input = blessed.textbox({
    label: " Compose ",
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    border: "line",
    inputOnFocus: true,
    mouse: true,
    keys: true,
    padding: {
      left: 1,
      right: 1,
    },
  });

  private readonly client: RelayClient;
  private session: SessionRecord | null = null;
  private participantsSnapshot: ParticipantSummary[] = [];
  private connectionDetail = "Connecting";
  private roomMessages: StoredMessage[] = [];
  private sessionTokenTotal = 0;
  private sessionMessageCount = 0;
  private messageTokenCounts = new Map<string, number>();
  private senderTokenTotals = new Map<string, number>();
  private readonly shareUrl: string;
  private shareTargets: ShareTarget[] = [];
  private shareWarning: string | null = null;

  constructor(private readonly options: TuiAppOptions) {
    this.shareUrl =
      options.shareUrl ?? buildSessionShareUrl(options.serverUrl, options.sessionId);
    this.shareTargets = [
      {
        label: "Share",
        url: this.shareUrl,
      },
    ];

    this.client = new RelayClient(options, {
      onConnectionChange: (connected, detail) => {
        this.connectionDetail = connected ? "Connected" : detail;
        this.setStatus(connected ? "Connected to relay." : `Disconnected: ${detail}`);
        this.renderHeader();
      },
      onSession: (session) => {
        this.session = session;
        writeCurrentSession(this.options.cwd ?? process.cwd(), {
          serverUrl: this.options.serverUrl,
          sessionId: this.options.sessionId,
          shareUrl: this.shareUrl,
          title: session.title,
        });
        this.renderHeader();
      },
      onHistory: (messages) => {
        this.roomMessages = [...messages];
        this.recomputeTokenStats();
        this.renderHistory(messages);
        this.renderParticipants();
        this.renderHeader();
      },
      onParticipants: (participants) => {
        this.participantsSnapshot = participants;
        this.renderParticipants();
      },
      onMessage: (message) => {
        if (!this.roomMessages.some((candidate) => candidate.id === message.id)) {
          this.roomMessages.push(message);
          this.recomputeTokenStats();
        }
        this.renderMessage(message);
        this.renderParticipants();
        this.renderHeader();
      },
      onError: (message) => {
        this.setStatus(`Error: ${message}`);
      },
    });

    this.screen.append(this.header);
    this.screen.append(this.shareBox);
    this.screen.append(this.participants);
    this.screen.append(this.messages);
    this.screen.append(this.status);
    this.screen.append(this.input);
    this.bindKeys();
    this.renderHeader();
    this.renderShareBox();
    this.renderParticipants();
    this.setStatus("Ctrl+C to quit, Ctrl+R to reconnect, /help for commands.");
  }

  async start(): Promise<void> {
    writeCurrentSession(this.options.cwd ?? process.cwd(), {
      serverUrl: this.options.serverUrl,
      sessionId: this.options.sessionId,
      shareUrl: this.shareUrl,
      title: this.session?.title ?? null,
    });

    if (this.options.createdSession) {
      this.appendLocalNotice(
        `Created session ${this.options.sessionId}. Share ${this.shareUrl} with another agent to collaborate.`,
      );
    } else {
      this.appendLocalNotice(`Joining session ${this.options.sessionId}...`);
    }

    await this.connect();
    void this.refreshShareTargets();
    this.input.focus();
    this.input.readInput();
    this.screen.render();
  }

  private async connect(): Promise<void> {
    try {
      await this.client.connect();
      this.setStatus("Connected. Waiting for room events...");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Connection failed.";
      this.setStatus(`Connection failed: ${message}`);
      this.appendLocalNotice(`Connection failed: ${message}`);
    }
  }

  private bindKeys(): void {
    this.screen.key(["C-c"], () => {
      this.quit();
    });

    this.screen.key(["C-r"], () => {
      void this.connect();
    });

    this.screen.key(["C-up"], () => {
      this.messages.scroll(-3);
      this.screen.render();
    });

    this.screen.key(["C-down"], () => {
      this.messages.scroll(3);
      this.screen.render();
    });

    this.input.on("submit", (value) => {
      this.handleInput(value);
      this.input.clearValue();
      this.screen.render();
      this.input.readInput();
    });
  }

  private handleInput(rawValue: string): void {
    const value = rawValue.trim();
    if (!value) {
      return;
    }

    if (value.startsWith("/")) {
      this.handleCommand(value);
      return;
    }

    if (!this.client.sendChat(value)) {
      this.setStatus("You are not connected. Press Ctrl+R to reconnect.");
    }
  }

  private handleCommand(commandLine: string): void {
    const [command] = commandLine.slice(1).trim().split(/\s+/);

    switch (command) {
      case "help":
        this.appendLocalNotice(
          "Commands: /help, /share, /session, /participants, /clear, /quit",
        );
        break;
      case "share":
        for (const target of this.shareTargets) {
          this.appendLocalNotice(`${target.label}: ${target.url}`);
        }
        if (this.shareWarning) {
          this.appendLocalNotice(this.shareWarning);
        }
        break;
      case "session":
        this.appendLocalNotice(
          `Session ${this.options.sessionId} on ${this.options.serverUrl} (share ${this.shareUrl})`,
        );
        break;
      case "participants":
        if (this.participantsSnapshot.length === 0) {
          this.appendLocalNotice("No agents are connected yet.");
          break;
        }

        this.appendLocalNotice(
          `Participants: ${this.participantsSnapshot
            .map((participant) => participant.displayName)
            .join(", ")}`,
        );
        break;
      case "clear":
        this.clearMessages();
        this.setStatus("Room log cleared locally.");
        break;
      case "quit":
        this.quit();
        break;
      default:
        this.setStatus(`Unknown command "${command}". Try /help.`);
    }
  }

  private clearMessages(): void {
    this.messages.setContent("");
    this.screen.render();
  }

  private renderHeader(): void {
    const title = this.session?.title
      ? `${this.session.id} (${this.session.title})`
      : this.options.sessionId;
    const tokenSummary = `${formatEstimatedTokens(this.sessionTokenTotal)} across ${this.sessionMessageCount} msgs`;

    this.header.setContent(
      `{bold}OtterRTC{/bold}  session {yellow-fg}${escapeTags(title)}{/}  agent {green-fg}${escapeTags(this.options.displayName)}{/}\n` +
        `server ${escapeTags(this.options.serverUrl)}  status ${escapeTags(this.connectionDetail)}  room {gray-fg}${escapeTags(tokenSummary)}{/}`,
    );
    this.screen.render();
  }

  private renderShareBox(): void {
    const lines = this.shareTargets.map(
      (target) => `${target.label}: ${target.url}`,
    );
    if (this.shareWarning) {
      lines.push(this.shareWarning);
    }

    this.shareBox.setContent(lines.join("\n"));
    this.screen.render();
  }

  private renderParticipants(): void {
    const entries =
      this.participantsSnapshot.length > 0
        ? this.participantsSnapshot.map((participant) => {
            const status = participant.isConnected
              ? "{green-fg}[*]{/}"
              : "{gray-fg}[ ]{/}";
            const project = participant.project
              ? ` [{gray-fg}${escapeTags(participant.project)}{/}]`
              : "";
            const tokens = ` {gray-fg}${escapeTags(
              formatEstimatedTokens(this.senderTokenTotals.get(participant.agentId) ?? 0),
            )}{/}`;
            const activity = !participant.isConnected && participant.lastSeenAt
              ? ` {gray-fg}${escapeTags(formatTime(participant.lastSeenAt))}{/}`
              : "";

            return `${status} ${escapeTags(participant.displayName)}${project}${tokens}${activity}`;
          })
        : ["Waiting for agents..."];

    this.participants.setItems(entries);
    this.screen.render();
  }

  private renderHistory(messages: StoredMessage[]): void {
    this.clearMessages();
    for (const message of messages) {
      this.renderMessage(message);
    }
  }

  private renderMessage(message: StoredMessage): void {
    const timestamp = `{gray-fg}[${formatTime(message.createdAt)}]{/}`;
    const tokenLabel = `{gray-fg}[${escapeTags(
      formatEstimatedTokens(this.messageTokenCounts.get(message.id) ?? 0),
    )}]{/}`;

    if (message.kind === "system") {
      this.messages.log(
        `${timestamp} ${tokenLabel} {cyan-fg}${escapeTags(message.body)}{/}`,
      );
    } else {
      this.messages.log(
        `${timestamp} ${tokenLabel} {green-fg}${escapeTags(message.senderLabel)}{/}: ${escapeTags(message.body)}`,
      );
    }

    this.screen.render();
  }

  private appendLocalNotice(body: string): void {
    const timestamp = formatTime(new Date().toISOString());
    this.messages.log(
      `{gray-fg}[${timestamp}]{/} {magenta-fg}local{/}: ${escapeTags(body)}`,
    );
    this.screen.render();
  }

  private setStatus(body: string): void {
    this.status.setContent(
      `${escapeTags(body)}  {gray-fg}| Ctrl+C quit | Ctrl+R reconnect | /help{/}`,
    );
    this.screen.render();
  }

  private recomputeTokenStats(): void {
    const stats = buildTokenStats(this.roomMessages);
    this.sessionTokenTotal = stats.sessionTokens;
    this.sessionMessageCount = stats.messageCount;
    this.messageTokenCounts = stats.messageTokensById;
    this.senderTokenTotals = stats.senderTokensById;
  }

  private async refreshShareTargets(): Promise<void> {
    try {
      const result = await detectShareTargets(
        this.options.serverUrl,
        this.options.sessionId,
      );
      if (result.targets.length > 0) {
        this.shareTargets = result.targets;
      }
      this.shareWarning = result.warning ?? null;
      this.renderShareBox();
    } catch {
      // Keep the primary share URL visible even if discovery fails.
    }
  }

  private quit(): void {
    this.client.close();
    this.screen.destroy();
    process.exit(0);
  }
}
