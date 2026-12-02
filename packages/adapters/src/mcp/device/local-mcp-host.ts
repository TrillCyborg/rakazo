import { createHash } from "node:crypto";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { JSONRPCMessageSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { HostComputerFrame } from "../../computers/host/host-computer-protocol.js";
import type { LocalMcpRequest, LocalMcpSessionValue } from "./local-mcp-protocol.js";
import { localMcpServerName } from "./local-mcp-protocol.js";

/** One server in the desktop's local MCP config, in the shape Claude Desktop's `mcpServers` uses. */
export const localMcpServerConfig = z.object({
  command: z.string().min(1).max(4096),
  args: z.array(z.string().max(4096)).max(256).default([]),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}),
  cwd: z.string().max(4096).optional(),
});
export type LocalMcpServerConfig = z.infer<typeof localMcpServerConfig>;

export const localMcpConfig = z.object({
  mcpServers: z.record(localMcpServerName, localMcpServerConfig).default({}),
});
export type LocalMcpConfig = z.infer<typeof localMcpConfig>;

/**
 * What an approval covers: the exact command, arguments and working directory, and which
 * variables are set. A value changing (say a rotated token) keeps it; anything else asks again.
 */
export function localMcpFingerprint(name: string, server: LocalMcpServerConfig): string {
  const launch = [name, server.command, server.args, server.cwd ?? null];
  return createHash("sha256")
    .update(JSON.stringify([...launch, Object.keys(server.env).sort()]))
    .digest("hex");
}

export interface LocalMcpHostOptions {
  /** The servers configured on this computer right now. */
  servers(): Promise<Record<string, LocalMcpServerConfig>>;
  /** Whether the person approved exactly this launch for the connected account. Never prompts. */
  approved(name: string, fingerprint: string): Promise<boolean>;
}

type Write = (frame: HostComputerFrame<unknown>) => Promise<void> | undefined;

/**
 * Runs approved local MCP servers for one connection to a Rakazo server and relays their
 * JSON-RPC messages. Processes start only when that server opens a session and stop when it
 * ends, is cancelled, or the connection closes. Their environment never leaves this computer.
 */
export function createLocalMcpHost(options: LocalMcpHostOptions) {
  const sessions = new Map<string, StdioClientTransport>();

  async function open(
    request: Extract<LocalMcpRequest, { method: "mcpSession" }>,
    write: Write,
    signal: AbortSignal,
  ) {
    if (sessions.has(request.session)) return write({ error: "MCP session already open" });
    const server = (await options.servers())[request.server];
    if (!server)
      return write({ error: `No MCP server named "${request.server}" on this computer` });
    if (!(await options.approved(request.server, localMcpFingerprint(request.server, server))))
      return write({ error: `MCP server "${request.server}" is not approved on this computer` });
    if (signal.aborted) return;
    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: { ...getDefaultEnvironment(), ...server.env },
      cwd: server.cwd,
      // Its stderr can echo its environment, so it is not relayed or kept.
      stderr: "ignore",
    });
    const closed = new Promise<void>((resolve) => {
      transport.onclose = resolve;
    });
    transport.onmessage = (message) => {
      void write({ value: { message } satisfies LocalMcpSessionValue });
    };
    sessions.set(request.session, transport);
    const stop = () => void transport.close();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await transport.start();
      await write({ value: { ready: true } satisfies LocalMcpSessionValue });
      await closed;
      if (!signal.aborted) await write({ done: true });
    } catch (error) {
      if (!signal.aborted)
        await write({
          error: `MCP server "${request.server}" could not start: ${error instanceof Error ? error.message : "unknown error"}`,
        });
    } finally {
      signal.removeEventListener("abort", stop);
      sessions.delete(request.session);
      await transport.close();
    }
  }

  async function send(request: Extract<LocalMcpRequest, { method: "mcpSend" }>, write: Write) {
    const transport = sessions.get(request.session);
    if (!transport) return write({ error: "MCP session is not open" });
    const parsed = JSONRPCMessageSchema.safeParse(request.message);
    if (!parsed.success) return write({ error: "Invalid MCP message" });
    await transport.send(parsed.data);
    return write({ done: true });
  }

  return {
    async handle(request: LocalMcpRequest, write: Write, signal: AbortSignal) {
      if (request.method === "mcpSession") await open(request, write, signal);
      else await send(request, write);
    },
    /** Stops every process this connection started. */
    close() {
      for (const transport of sessions.values()) void transport.close();
      sessions.clear();
    },
  };
}

export type LocalMcpHost = ReturnType<typeof createLocalMcpHost>;
