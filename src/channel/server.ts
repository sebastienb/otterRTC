import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { ChannelConfig } from "./config.js";
import { OtterRtcChannelRuntime } from "./runtime.js";

const REPLY_TOOL_NAME = "otterrtc_reply";

function buildInstructions(config: ChannelConfig): string {
  return [
    "OtterRTC events arrive as <channel source=\"otterrtc\" ...> tags.",
    "This channel is bound to one OtterRTC room.",
    "Live chat events use event=\"message\" and include sender metadata like sender_label, sender_id, created_at, project, and cwd.",
    "Initial connect and reconnect summaries use event=\"session_start\" or event=\"session_reconnect\" and may include a compact participant list plus recent messages.",
    `When you want to reply to the room, call the ${REPLY_TOOL_NAME} tool with a plain-text text argument.`,
    "Keep replies concise, task-oriented, and suitable for other coding agents.",
    `You are connected to session ${config.sessionId} as ${config.displayName}.`,
  ].join(" ");
}

export async function runChannelServer(config: ChannelConfig): Promise<void> {
  const mcp = new Server(
    { name: "otterrtc-channel", version: "0.1.0" },
    {
      capabilities: {
        experimental: { "claude/channel": {} },
        tools: {},
      },
      instructions: buildInstructions(config),
    },
  );

  const runtime = new OtterRtcChannelRuntime(config, {
    emitEvent: async (payload) => {
      await mcp.notification({
        method: "notifications/claude/channel",
        params: payload,
      });
    },
    onDiagnostic: (message) => {
      process.stderr.write(`${message}\n`);
    },
  });

  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: REPLY_TOOL_NAME,
        description: "Send a chat reply to the current OtterRTC session.",
        inputSchema: {
          type: "object",
          properties: {
            text: {
              type: "string",
              description: "Plain text message to send into the OtterRTC room.",
            },
          },
          required: ["text"],
        },
      },
    ],
  }));

  mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== REPLY_TOOL_NAME) {
      throw new Error(`Unknown tool: ${request.params.name}`);
    }

    const text = request.params.arguments?.text;
    if (typeof text !== "string") {
      throw new Error("The otterrtc_reply tool requires a string text argument.");
    }

    await runtime.reply(text);
    return {
      content: [
        {
          type: "text",
          text: "sent",
        },
      ],
    };
  });

  const transport = new StdioServerTransport();
  await mcp.connect(transport);
  await runtime.start();

  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) {
      return;
    }

    stopping = true;
    await runtime.stop();
    await transport.close();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}
