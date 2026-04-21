import { InvalidArgumentError } from "commander";
import { normalizeServerUrl } from "../shared/urls.js";

export interface BridgeTargetOptions {
  sessionUrl?: string;
  server?: string;
  session?: string;
}

export interface ResolvedBridgeTarget {
  serverUrl: string;
  sessionId: string;
}

export function resolveBridgeTarget(
  options: BridgeTargetOptions,
): ResolvedBridgeTarget {
  if (options.sessionUrl) {
    try {
      const url = new URL(options.sessionUrl);
      const sessionId =
        url.searchParams.get("session_id") ??
        url.searchParams.get("session") ??
        null;

      if (!sessionId) {
        throw new InvalidArgumentError(
          "Session URL must include ?session_id=<id> or ?session=<id>.",
        );
      }

      url.pathname = "";
      url.search = "";
      url.hash = "";

      return {
        serverUrl: normalizeServerUrl(url.toString()),
        sessionId,
      };
    } catch (error) {
      if (error instanceof InvalidArgumentError) {
        throw error;
      }

      throw new InvalidArgumentError("Invalid session URL.");
    }
  }

  if (!options.server || !options.session) {
    throw new InvalidArgumentError(
      "Provide either --url <session-url> or both --server <url> and --session <id>.",
    );
  }

  return {
    serverUrl: normalizeServerUrl(options.server),
    sessionId: options.session,
  };
}
