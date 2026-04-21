import type { StoredMessage } from "../shared/protocol.js";

export interface TokenStats {
  sessionTokens: number;
  messageCount: number;
  messageTokensById: Map<string, number>;
  senderTokensById: Map<string, number>;
}

export function estimateTextTokens(text: string): number {
  const normalized = text.trim();
  if (normalized.length === 0) {
    return 0;
  }

  return Math.max(1, Math.ceil(Buffer.byteLength(normalized, "utf8") / 4));
}

export function formatEstimatedTokens(tokenCount: number): string {
  if (tokenCount <= 0) {
    return "0 tok";
  }

  return `~${tokenCount} tok`;
}

export function buildTokenStats(messages: StoredMessage[]): TokenStats {
  const seenMessageIds = new Set<string>();
  const messageTokensById = new Map<string, number>();
  const senderTokensById = new Map<string, number>();

  let sessionTokens = 0;
  let messageCount = 0;

  for (const message of messages) {
    if (seenMessageIds.has(message.id)) {
      continue;
    }

    seenMessageIds.add(message.id);
    const tokenCount = estimateTextTokens(message.body);

    messageTokensById.set(message.id, tokenCount);
    senderTokensById.set(
      message.senderId,
      (senderTokensById.get(message.senderId) ?? 0) + tokenCount,
    );
    sessionTokens += tokenCount;
    messageCount += 1;
  }

  return {
    sessionTokens,
    messageCount,
    messageTokensById,
    senderTokensById,
  };
}
