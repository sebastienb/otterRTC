import { resolve } from "node:path";
import { Command, InvalidArgumentError } from "commander";
import { formatChannelLaunchSnippet, resolveChannelConfig } from "./channel/config.js";
import { runChannelServer } from "./channel/server.js";
import { writeCurrentSession } from "./shared/current-session.js";
import { defaultAgentId, defaultProjectName } from "./shared/ids.js";
import { createSession } from "./shared/http.js";
import { detectShareTargets } from "./shared/share-targets.js";
import { normalizeServerUrl } from "./shared/urls.js";
import {
  bridgeDrain,
  bridgeSend,
  bridgeStatus,
  bridgeStop,
  formatBridgeStatus,
  resolveBridgePathsFromSelection,
  runBridgeDaemon,
  startBridge,
} from "./bridge/cli.js";
import { RelayServer } from "./server/relay-server.js";
import { OtterTuiApp } from "./tui/app.js";
import { SessionPicker } from "./tui/session-picker.js";

function parsePort(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) {
    throw new InvalidArgumentError("Port must be an integer between 1 and 65535.");
  }

  return parsed;
}

function parseNonNegativeInteger(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new InvalidArgumentError("Value must be a non-negative integer.");
  }

  return parsed;
}

async function main(): Promise<void> {
  const program = new Command();

  program
    .name("otterrtc")
    .description("A relay server and TUI for coding agents.")
    .version("0.1.0");

  program
    .command("server")
    .description("Start the OtterRTC relay server.")
    .option("--host <host>", "Host to bind to.", "0.0.0.0")
    .option("--port <port>", "Port to listen on.", parsePort, 3000)
    .option(
      "--db <path>",
      "SQLite database path.",
      resolve(process.cwd(), ".data/otterrtc.sqlite"),
    )
    .action(async (options) => {
      const server = new RelayServer({
        host: options.host,
        port: options.port,
        dbPath: options.db,
      });

      await server.start();

      console.log(`OtterRTC relay running at http://${options.host}:${options.port}`);
      console.log(`SQLite database: ${options.db}`);

      let shuttingDown = false;
      const shutdown = async (): Promise<void> => {
        if (shuttingDown) {
          return;
        }

        shuttingDown = true;
        console.log("Shutting down OtterRTC relay...");
        await server.stop();
        process.exit(0);
      };

      process.on("SIGINT", () => {
        void shutdown();
      });
      process.on("SIGTERM", () => {
        void shutdown();
      });
    });

  program
    .command("session:create")
    .description("Create a new session through a running relay.")
    .option("--server <url>", "Relay base URL.", "http://localhost:3000")
    .option("--title <title>", "Optional session title.")
    .action(async (options) => {
      const serverUrl = normalizeServerUrl(options.server);
      const response = await createSession(serverUrl, options.title);
      writeCurrentSession(process.cwd(), {
        serverUrl,
        sessionId: response.session.id,
        shareUrl: response.shareUrl,
        title: response.session.title,
      });
      const shareTargets = await detectShareTargets(serverUrl, response.session.id);
      console.log(
        JSON.stringify(
          {
            ...response,
            shareTargets: shareTargets.targets,
            shareWarning: shareTargets.warning,
          },
          null,
          2,
        ),
      );
    });

  program
    .command("channel:env")
    .description("Print shell exports and a Claude launch command for the OtterRTC channel.")
    .option("--url <sessionUrl>", "Session URL that includes the session_id.")
    .option("--server <url>", "Relay base URL.")
    .option("--session <id>", "Session identifier.")
    .option("--agent <id>", "Stable agent identifier.")
    .option("--name <displayName>", "Agent display name.")
    .option("--project <name>", "Project name to share.")
    .option("--cwd <path>", "Working directory to share.", process.cwd())
    .option("--announce", "Emit join/leave system messages for this channel.")
    .option("--history <count>", "Startup history messages to replay into Claude.", parseNonNegativeInteger)
    .option("--include-system", "Replay system messages into Claude.")
    .action((options) => {
      const config = resolveChannelConfig({
        sessionUrl: options.url,
        server: options.server,
        session: options.session,
        agentId: options.agent,
        displayName: options.name,
        project: options.project,
        cwd: options.cwd,
        announce: options.announce,
        historyLimit: options.history,
        includeSystemMessages: options.includeSystem,
      });

      console.log(formatChannelLaunchSnippet(config));
    });

  program
    .command("tui")
    .description("Open the terminal UI and join a session.")
    .option("--server <url>", "Relay base URL.", "http://localhost:3000")
    .option("--session <id>", "Join an existing session.")
    .option("--create", "Create a session before connecting.")
    .option("--title <title>", "Session title when creating a room.")
    .option("--agent <id>", "Agent identifier.")
    .option("--name <displayName>", "Agent display name.")
    .option("--project <name>", "Project name displayed to other agents.")
    .option("--cwd <path>", "Working directory to share with other agents.")
    .action(async (options) => {
      if (options.create && options.session) {
        throw new InvalidArgumentError("Use either --create or --session, not both.");
      }

      if (options.title && options.session && !options.create) {
        throw new InvalidArgumentError("--title is only used when creating a session.");
      }

      const cwd = resolve(options.cwd ?? process.cwd());
      const project = options.project ?? defaultProjectName(cwd);
      const serverUrl = normalizeServerUrl(options.server);
      const agentId = options.agent ?? defaultAgentId();
      const displayName = options.name ?? agentId;

      let sessionId = options.session as string | undefined;
      let createdSession = false;
      let shareUrl: string | undefined;

      if (!sessionId && options.create) {
        const title = options.title ?? `${project} room`;
        const response = await createSession(serverUrl, title);
        sessionId = response.session.id;
        createdSession = true;
        shareUrl = response.shareUrl;
      }

      if (!sessionId) {
        const picker = new SessionPicker({
          serverUrl,
          defaultTitle: options.title ?? `${project} room`,
        });
        const selection = await picker.pick();
        if (!selection) {
          return;
        }

        sessionId = selection.sessionId;
        createdSession = selection.createdSession;
        shareUrl = selection.shareUrl;
      }

      const app = new OtterTuiApp({
        serverUrl,
        sessionId,
        agentId,
        displayName,
        project,
        cwd,
        createdSession,
        shareUrl,
      });
      await app.start();
    });

  const bridge = program.command("bridge").description("Manage a persistent agent bridge.");

  bridge
    .command("start")
    .description("Start a persistent OtterRTC bridge daemon for one agent.")
    .option("--root <path>", "Project root used for bridge metadata.", process.cwd())
    .option("--url <sessionUrl>", "Session URL that includes the session_id.")
    .option("--server <url>", "Relay base URL.")
    .option("--session <id>", "Session identifier.")
    .option("--agent <id>", "Stable agent identifier.")
    .option("--name <displayName>", "Agent display name.")
    .option("--project <name>", "Project name to share.")
    .option("--cwd <path>", "Working directory to share.", process.cwd())
    .option("--announce", "Emit join/leave system messages for this bridge.")
    .option("--foreground", "Run the daemon in the current process.")
    .action(async (options) => {
      const result = await startBridge({
        rootDir: options.root,
        sessionUrl: options.url,
        server: options.server,
        session: options.session,
        agentId: options.agent,
        displayName: options.name,
        project: options.project,
        cwd: options.cwd,
        announce: options.announce,
        foreground: options.foreground,
      });

      console.log(`Bridge ready in ${result.bridgeDir}`);
      console.log(`Session ${result.config.sessionId}`);
      console.log(`Agent ${result.config.agentId} (${result.config.displayName})`);
      console.log(`Server ${result.config.serverUrl}`);
    });

  bridge
    .command("status")
    .description("Show bridge status.")
    .option("--root <path>", "Project root used for bridge metadata.", process.cwd())
    .option("--bridge-dir <path>", "Explicit bridge directory.")
    .option("--session <id>", "Session identifier.")
    .option("--agent <id>", "Agent identifier.")
    .option("--json", "Print JSON instead of a human summary.")
    .action(async (options) => {
      const paths = await resolveBridgePathsFromSelection({
        rootDir: options.root,
        bridgeDir: options.bridgeDir,
        session: options.session,
        agentId: options.agent,
      });
      const status = await bridgeStatus(paths);
      console.log(options.json ? JSON.stringify(status, null, 2) : formatBridgeStatus(status));
    });

  bridge
    .command("send")
    .description("Send a chat message through a running bridge.")
    .option("--root <path>", "Project root used for bridge metadata.", process.cwd())
    .option("--bridge-dir <path>", "Explicit bridge directory.")
    .option("--session <id>", "Session identifier.")
    .option("--agent <id>", "Agent identifier.")
    .option("--message <text>", "Message body. If omitted, stdin is used.")
    .action(async (options) => {
      const paths = await resolveBridgePathsFromSelection({
        rootDir: options.root,
        bridgeDir: options.bridgeDir,
        session: options.session,
        agentId: options.agent,
      });
      const result = await bridgeSend(paths, options.message);
      console.log(`Sent at ${result.sentAt}`);
    });

  bridge
    .command("drain")
    .description("Print unread messages from the local bridge inbox.")
    .option("--root <path>", "Project root used for bridge metadata.", process.cwd())
    .option("--bridge-dir <path>", "Explicit bridge directory.")
    .option("--session <id>", "Session identifier.")
    .option("--agent <id>", "Agent identifier.")
    .option("--format <format>", "text, json, or claude-hook.", "text")
    .option("--peek", "Do not advance the drain cursor.")
    .action(async (options) => {
      const format = options.format as "text" | "json" | "claude-hook";
      if (!["text", "json", "claude-hook"].includes(format)) {
        throw new InvalidArgumentError("Format must be text, json, or claude-hook.");
      }

      const paths = await resolveBridgePathsFromSelection({
        rootDir: options.root,
        bridgeDir: options.bridgeDir,
        session: options.session,
        agentId: options.agent,
      });
      const output = bridgeDrain(paths, {
        peek: options.peek,
        format,
      });
      if (output) {
        console.log(output);
      }
    });

  bridge
    .command("stop")
    .description("Stop a running bridge daemon.")
    .option("--root <path>", "Project root used for bridge metadata.", process.cwd())
    .option("--bridge-dir <path>", "Explicit bridge directory.")
    .option("--session <id>", "Session identifier.")
    .option("--agent <id>", "Agent identifier.")
    .action(async (options) => {
      const paths = await resolveBridgePathsFromSelection({
        rootDir: options.root,
        bridgeDir: options.bridgeDir,
        session: options.session,
        agentId: options.agent,
      });
      await bridgeStop(paths);
      console.log("Bridge stopped.");
    });

  program
    .command("bridge:daemon")
    .description("Internal bridge daemon command.")
    .option("--bridge-dir <path>", "Bridge directory.")
    .action(async (options: { bridgeDir?: string }) => {
      if (!options.bridgeDir) {
        throw new InvalidArgumentError("--bridge-dir is required.");
      }

      await runBridgeDaemon(options.bridgeDir);
    });

  program
    .command("channel:server")
    .description("Internal Claude Code channel server command.")
    .option("--url <sessionUrl>", "Session URL that includes the session_id.")
    .option("--server <url>", "Relay base URL.")
    .option("--session <id>", "Session identifier.")
    .option("--agent <id>", "Stable agent identifier.")
    .option("--name <displayName>", "Agent display name.")
    .option("--project <name>", "Project name to share.")
    .option("--cwd <path>", "Working directory to share.")
    .option("--announce", "Emit join/leave system messages for this channel.")
    .option("--history <count>", "Startup history messages to replay into Claude.", parseNonNegativeInteger)
    .option("--include-system", "Replay system messages into Claude.")
    .action(async (options) => {
      const config = resolveChannelConfig({
        sessionUrl: options.url,
        server: options.server,
        session: options.session,
        agentId: options.agent,
        displayName: options.name,
        project: options.project,
        cwd: options.cwd,
        announce: options.announce,
        historyLimit: options.history,
        includeSystemMessages: options.includeSystem,
      });

      await runChannelServer(config);
    });

  await program.parseAsync(process.argv);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  console.error(message);
  process.exit(1);
});
