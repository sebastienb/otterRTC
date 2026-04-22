import { RelaySocket, type RelaySocketOptions } from "../shared/relay-socket.js";
import type {
  ParticipantSummary,
  SessionRecord,
  StoredMessage,
} from "../shared/protocol.js";

export type RelayClientOptions = RelaySocketOptions;

export interface RelayClientHandlers {
  onConnectionChange?: (connected: boolean, detail: string) => void;
  onSession?: (session: SessionRecord) => void;
  onHistory?: (messages: StoredMessage[]) => void;
  onParticipants?: (participants: ParticipantSummary[]) => void;
  onMessage?: (message: StoredMessage) => void;
  onError?: (message: string) => void;
}

export class RelayClient {
  private readonly socket: RelaySocket;

  constructor(
    options: RelayClientOptions,
    handlers: RelayClientHandlers,
  ) {
    this.socket = new RelaySocket(options, handlers);
  }

  isConnected(): boolean {
    return this.socket.isConnected();
  }

  async connect(): Promise<void> {
    await this.socket.connect();
  }

  sendChat(body: string): boolean {
    return this.socket.sendChat(body);
  }

  close(): void {
    this.socket.close();
  }
}
