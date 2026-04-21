import blessed from "blessed";
import { createSession, fetchSessions } from "../shared/http.js";
import type { SessionSummary } from "../shared/protocol.js";

export interface SessionPickerOptions {
  serverUrl: string;
  defaultTitle: string;
}

export interface SessionPickerResult {
  sessionId: string;
  createdSession: boolean;
  shareUrl?: string;
}

function escapeTags(value: string): string {
  return value.replace(/[{}]/g, "\\$&");
}

function formatTimestamp(isoTimestamp: string): string {
  return new Date(isoTimestamp).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSessionEntry(session: SessionSummary): string {
  const title = session.title ? ` ${session.title}` : "";
  const participants =
    session.participantCount > 0
      ? ` ${session.connectedParticipantCount}/${session.participantCount} online`
      : " empty";

  return `${session.id}${title}  ${participants}  ${formatTimestamp(session.updatedAt)}`;
}

export class SessionPicker {
  private readonly screen = blessed.screen({
    smartCSR: true,
    fullUnicode: false,
    title: "OtterRTC Session Picker",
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

  private readonly sessionsList = blessed.list({
    label: " Sessions ",
    top: 3,
    left: 0,
    right: 0,
    bottom: 3,
    border: "line",
    keys: true,
    mouse: true,
    tags: true,
    style: {
      selected: {
        bg: "blue",
      },
    },
    padding: {
      left: 1,
      right: 1,
    },
  });

  private readonly status = blessed.box({
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    border: "line",
    tags: true,
    padding: {
      left: 1,
      right: 1,
    },
  });

  private sessions: SessionSummary[] = [];
  private settled = false;
  private resolver?: (value: SessionPickerResult | null) => void;

  constructor(private readonly options: SessionPickerOptions) {
    this.screen.append(this.header);
    this.screen.append(this.sessionsList);
    this.screen.append(this.status);
    this.renderHeader();
    this.setStatus("Loading sessions...");
    this.bindKeys();
  }

  async pick(): Promise<SessionPickerResult | null> {
    await this.refreshSessions();
    this.sessionsList.focus();
    this.screen.render();

    return new Promise((resolve) => {
      this.resolver = resolve;

      this.sessionsList.on("select", (_item, index) => {
        const session = this.sessions[index];
        if (!session) {
          return;
        }

        this.finish({
          sessionId: session.id,
          createdSession: false,
        });
      });

      this.screen.key(["enter"], () => {
        const selectedIndex = (this.sessionsList as unknown as { selected: number }).selected;
        const session = this.sessions[selectedIndex];
        if (!session) {
          return;
        }

        this.finish({
          sessionId: session.id,
          createdSession: false,
        });
      });
    });
  }

  private bindKeys(): void {
    this.screen.key(["C-c", "q", "escape"], () => {
      this.cancel();
    });

    this.screen.key(["r"], () => {
      void this.refreshSessions();
    });

    this.screen.key(["n", "c"], () => {
      void this.createSessionAndJoin();
    });
  }

  private async refreshSessions(): Promise<void> {
    this.setStatus("Loading sessions from the relay...");

    try {
      const response = await fetchSessions(this.options.serverUrl, 100);
      this.sessions = response.sessions;

      const entries =
        this.sessions.length > 0
          ? this.sessions.map(formatSessionEntry)
          : ["No sessions yet. Press n to create one."];

      this.sessionsList.setItems(entries);
      this.sessionsList.select(0);
      this.setStatus(
        "Enter join  |  n create new  |  r refresh  |  q quit",
      );
      this.screen.render();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to load sessions.";
      this.sessions = [];
      this.sessionsList.setItems(["Unable to load sessions. Press r to retry."]);
      this.setStatus(`Error: ${escapeTags(message)}`);
      this.screen.render();
    }
  }

  private async createSessionAndJoin(): Promise<void> {
    this.setStatus(`Creating "${escapeTags(this.options.defaultTitle)}"...`);

    try {
      const response = await createSession(
        this.options.serverUrl,
        this.options.defaultTitle,
      );

      this.finish(
        {
          sessionId: response.session.id,
          createdSession: true,
          shareUrl: response.shareUrl,
        },
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to create session.";
      this.setStatus(`Error: ${escapeTags(message)}`);
      this.screen.render();
    }
  }

  private finish(result: SessionPickerResult): void {
    if (this.settled) {
      return;
    }

    this.settled = true;
    this.resolver?.(result);
    this.screen.destroy();
  }

  private cancel(): void {
    if (this.settled) {
      return;
    }

    this.settled = true;
    this.resolver?.(null);
    this.screen.destroy();
  }

  private renderHeader(): void {
    this.header.setContent(
      `{bold}OtterRTC{/bold}  session browser  server ${escapeTags(this.options.serverUrl)}\n` +
        `Choose an existing session or create a new one.`,
    );
  }

  private setStatus(body: string): void {
    this.status.setContent(escapeTags(body));
  }
}
