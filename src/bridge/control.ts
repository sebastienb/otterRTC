import { createConnection } from "node:net";
import { readBridgeConfig, readBridgeState } from "./storage.js";
import type {
  BridgeControlCommand,
  BridgeControlResponse,
  BridgeStatusPayload,
} from "./protocol.js";
import type { BridgePaths } from "./paths.js";

function parseResponse(raw: string): BridgeControlResponse {
  return JSON.parse(raw) as BridgeControlResponse;
}

export async function sendBridgeCommand<T = unknown>(
  paths: BridgePaths,
  command: BridgeControlCommand,
): Promise<T> {
  const state = readBridgeState(paths);
  const config = readBridgeConfig(paths);

  if (!state?.controlPort || !config) {
    throw new Error("Bridge is not running.");
  }

  const controlPort = state.controlPort;

  return new Promise<T>((resolve, reject) => {
    const socket = createConnection({
      host: "127.0.0.1",
      port: controlPort,
    });

    let buffer = "";

    socket.on("connect", () => {
      socket.write(`${JSON.stringify(command)}\n`);
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }

      const line = buffer.slice(0, newlineIndex);
      const response = parseResponse(line);
      socket.end();

      if (!response.ok) {
        reject(new Error(response.error));
        return;
      }

      resolve(response.result as T);
    });

    socket.on("error", (error) => {
      reject(error);
    });
  });
}

export async function getBridgeStatus(paths: BridgePaths): Promise<BridgeStatusPayload> {
  return sendBridgeCommand<BridgeStatusPayload>(paths, {
    type: "status",
  });
}
