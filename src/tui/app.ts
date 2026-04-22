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

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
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
    vi: true,
    mouse: true,
    scrollable: true,
    scrollback: 2_000,
    alwaysScroll: true,
    wrap: true,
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

  private readonly input = blessed.box({
    label: " Compose ",
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    border: "line",
    mouse: true,
    tags: true,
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
  private composeValue = "";
  private followTail = true;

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
    this.applyLayout();
    this.renderHeader();
    this.renderShareBox();
    this.renderParticipants();
    this.renderComposeInput();
    this.setStatus("Type to compose. Arrow keys and PgUp/PgDn scroll history. /help for commands.");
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

    this.screen.on("keypress", (character, key) => {
      if (key.ctrl || key.meta) {
        return;
      }

      switch (key.name) {
        case "up":
          this.scrollMessages(-1);
          return;
        case "down":
          this.scrollMessages(1);
          return;
        case "pageup":
          this.scrollMessages(-(this.messages.height as number) + 4);
          return;
        case "pagedown":
          this.scrollMessages((this.messages.height as number) - 4);
          return;
        case "home":
          this.messages.setScroll(0);
          this.followTail = false;
          this.screen.render();
          return;
        case "end":
          this.messages.setScrollPerc(100);
          this.followTail = true;
          this.screen.render();
          return;
        case "enter":
          this.submitCompose();
          return;
        case "backspace":
          if (this.composeValue.length > 0) {
            this.composeValue = this.composeValue.slice(0, -1);
            this.renderComposeInput();
          }
          return;
        case "delete":
          if (this.composeValue.length > 0) {
            this.composeValue = this.composeValue.slice(0, -1);
            this.renderComposeInput();
          }
          return;
        case "escape":
          if (this.composeValue.length > 0) {
            this.composeValue = "";
            this.renderComposeInput();
          }
          return;
        case "tab":
          this.composeValue += "  ";
          this.renderComposeInput();
          return;
        default:
          break;
      }

      if (!character) {
        return;
      }

      this.composeValue += character.replace(/\r?\n/g, "");
      this.renderComposeInput();
    });

    this.messages.on("click", () => {
      this.screen.render();
    });

    this.messages.on("wheelup", () => {
      this.scrollMessages(-3);
    });

    this.messages.on("wheeldown", () => {
      this.scrollMessages(3);
    });

    this.screen.on("resize", () => {
      this.applyLayout();
      this.renderHeader();
      this.renderShareBox();
      this.renderParticipants();
      this.renderComposeInput();
      this.screen.render();
    });
  }

  private applyLayout(): void {
    const width =
      typeof this.screen.width === "number"
        ? this.screen.width
        : Number.parseInt(String(this.screen.width), 10) || 80;
    const height =
      typeof this.screen.height === "number"
        ? this.screen.height
        : Number.parseInt(String(this.screen.height), 10) || 24;

    const headerHeight = 3;
    const statusHeight = 1;
    const inputHeight = 3;
    const footerReserved = statusHeight + inputHeight;
    const showShare = height >= 14;
    const shareLineCount = this.shareTargets.length + (this.shareWarning ? 1 : 0);
    const maxShareHeight = Math.max(3, Math.floor((height - headerHeight - footerReserved) / 3));
    const shareHeight = showShare ? clamp(shareLineCount + 2, 3, maxShareHeight) : 0;
    const bodyTop = headerHeight + shareHeight;
    const bodyHeight = Math.max(3, height - bodyTop - footerReserved);
    const narrowLayout = width < 96 || height < 22;
    const showParticipants = (!narrowLayout && width >= 60 && bodyHeight >= 3) || (narrowLayout && bodyHeight >= 6);

    this.header.top = 0;
    this.header.left = 0;
    this.header.width = width;
    this.header.height = headerHeight;

    this.shareBox.top = headerHeight;
    this.shareBox.left = 0;
    this.shareBox.width = width;
    this.shareBox.height = shareHeight;
    if (showShare) {
      this.shareBox.show();
    } else {
      this.shareBox.hide();
    }

    if (!showParticipants) {
      this.participants.hide();
      this.messages.top = bodyTop;
      this.messages.left = 0;
      this.messages.width = width;
      this.messages.height = bodyHeight;
    } else if (narrowLayout) {
      this.participants.show();
      const participantsHeight = clamp(
        Math.floor(bodyHeight * 0.28),
        3,
        Math.max(3, bodyHeight - 3),
      );
      const messagesHeight = Math.max(3, bodyHeight - participantsHeight);

      this.messages.top = bodyTop;
      this.messages.left = 0;
      this.messages.width = width;
      this.messages.height = messagesHeight;

      this.participants.top = bodyTop + messagesHeight;
      this.participants.left = 0;
      this.participants.width = width;
      this.participants.height = participantsHeight;
    } else {
      this.participants.show();
      const participantsWidth = clamp(Math.floor(width * 0.28), 24, 40);

      this.participants.top = bodyTop;
      this.participants.left = 0;
      this.participants.width = participantsWidth;
      this.participants.height = bodyHeight;

      this.messages.top = bodyTop;
      this.messages.left = participantsWidth;
      this.messages.width = width - participantsWidth;
      this.messages.height = bodyHeight;
    }

    this.status.left = 0;
    this.status.width = width;
    this.status.height = statusHeight;
    this.status.top = height - footerReserved;

    this.input.left = 0;
    this.input.width = width;
    this.input.height = inputHeight;
    this.input.top = height - inputHeight;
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
          "Commands: /help, /share, /session, /participants, /clear, /quit. Use Up/Down/PgUp/PgDn/Home/End to scroll history while typing anytime.",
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
    this.followTail = true;
    this.screen.render();
  }

  private submitCompose(): void {
    const value = this.composeValue;
    this.composeValue = "";
    this.renderComposeInput();
    this.handleInput(value);
  }

  private scrollMessages(delta: number): void {
    this.messages.scroll(delta);
    this.followTail = this.messages.getScrollPerc() >= 99;
    this.screen.render();
  }

  private renderComposeInput(): void {
    const screenWidth =
      typeof this.screen.width === "number"
        ? this.screen.width
        : Number.parseInt(String(this.screen.width), 10) || 80;
    const usableWidth = Math.max(8, screenWidth - 8);
    const cursor = "{inverse} {/}";
    const draft =
      this.composeValue.length >= usableWidth
        ? `...${this.composeValue.slice(-(usableWidth - 3))}`
        : this.composeValue;
    this.input.setContent(`${escapeTags(draft)}${cursor}`);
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
    this.applyLayout();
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
    const width =
      typeof this.screen.width === "number"
        ? this.screen.width
        : Number.parseInt(String(this.screen.width), 10) || 80;
    const height =
      typeof this.screen.height === "number"
        ? this.screen.height
        : Number.parseInt(String(this.screen.height), 10) || 24;
    this.participants.setLabel(width < 96 || height < 22 ? " Agents (bottom) " : " Agents ");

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

    if (this.followTail) {
      this.messages.setScrollPerc(100);
    }
    this.screen.render();
  }

  private appendLocalNotice(body: string): void {
    const timestamp = formatTime(new Date().toISOString());
    this.messages.log(
      `{gray-fg}[${timestamp}]{/} {magenta-fg}local{/}: ${escapeTags(body)}`,
    );
    if (this.followTail) {
      this.messages.setScrollPerc(100);
    }
    this.screen.render();
  }

  private setStatus(body: string): void {
    this.status.setContent(
      `${escapeTags(body)}  {gray-fg}| Ctrl+C quit | Ctrl+R reconnect | Up/Down scroll | PgUp/PgDn page | Enter send | Esc clear{/}`,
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
