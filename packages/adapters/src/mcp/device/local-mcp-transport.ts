import { randomUUID } from "node:crypto";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { JSONRPCMessageSchema } from "@modelcontextprotocol/sdk/types.js";
import type { UserDeviceGateway } from "../../computers/host/user-device-protocol.js";
import type { LocalMcpSessionValue } from "./local-mcp-protocol.js";

export interface LocalMcpTarget {
  userId: string;
  deviceId: string;
  /** The server's name in that computer's own config. */
  server: string;
  botId: string;
  runId?: string;
}

/**
 * An MCP client transport whose process runs on the user's computer. Messages cross the same
 * outbound connection the desktop opened for "Let bots use this computer": one long request carries
 * what the process writes, and each message to it is a request of its own. When the computer is
 * offline nothing starts; when it disconnects the session closes, so pending calls fail.
 */
export class LocalMcpTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private readonly session = randomUUID();
  private readonly stop = new AbortController();
  private closed = false;

  constructor(
    private readonly devices: UserDeviceGateway,
    private readonly target: LocalMcpTarget,
  ) {}

  async start(): Promise<void> {
    const { userId, deviceId, server, botId, runId } = this.target;
    const values = this.devices
      .request<LocalMcpSessionValue>(
        userId,
        { method: "mcpSession", botId, runId, server, session: this.session },
        this.stop.signal,
        deviceId,
      )
      [Symbol.asyncIterator]();
    // The desktop answers once the process is running, or refuses (not approved, not found).
    const first = await values.next();
    if (first.done || !("ready" in first.value)) {
      this.finish();
      throw new Error("The MCP server on your computer did not start");
    }
    void this.pump(values);
  }

  private async pump(values: AsyncIterator<LocalMcpSessionValue>) {
    try {
      for (;;) {
        const next = await values.next();
        if (next.done) break;
        if (!("message" in next.value)) continue;
        const parsed = JSONRPCMessageSchema.safeParse(next.value.message);
        if (parsed.success) this.onmessage?.(parsed.data);
        else this.onerror?.(new Error("The MCP server on your computer sent an invalid message"));
      }
    } catch (error) {
      if (!this.closed) this.onerror?.(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.finish();
    }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) throw new Error("The MCP server on your computer is not running");
    const { userId, deviceId, botId, runId } = this.target;
    for await (const _ of this.devices.request(
      userId,
      { method: "mcpSend", botId, runId, session: this.session, message },
      this.stop.signal,
      deviceId,
    )) {
      // A send answers with `done` only.
    }
  }

  async close(): Promise<void> {
    this.finish();
  }

  private finish() {
    if (this.closed) return;
    this.closed = true;
    this.stop.abort();
    this.onclose?.();
  }
}
