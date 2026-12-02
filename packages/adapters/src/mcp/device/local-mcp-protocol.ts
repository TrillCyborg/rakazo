import { z } from "zod";

/** The transport of an MCP server row whose process runs on the user's own computer. */
export const LOCAL_MCP_TRANSPORT = "local";

/** A server's name in the desktop's local MCP config, and the `command` of its server row. */
export const localMcpServerName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/);

const session = z.string().uuid();
const base = { botId: z.string().min(1).max(256), runId: z.string().min(1).max(256).optional() };

/**
 * Requests that reach an MCP server running on the user's own computer. `mcpSession` streams the
 * process's JSON-RPC messages back until it exits or the request is cancelled; `mcpSend` writes one
 * message to that session's process. The command, arguments and environment never leave the
 * computer: the server names the server only.
 */
export const localMcpRequest = z.discriminatedUnion("method", [
  z.object({ ...base, method: z.literal("mcpSession"), server: localMcpServerName, session }),
  z.object({ ...base, method: z.literal("mcpSend"), session, message: z.unknown() }),
]);
export type LocalMcpRequest = z.infer<typeof localMcpRequest>;

/** Values of an `mcpSession` stream: one ready marker once the process started, then messages. */
export type LocalMcpSessionValue = { ready: true } | { message: unknown };

/** What the desktop registers with the server: names only. */
export const localMcpRegistration = z.object({
  servers: z.array(z.object({ name: localMcpServerName })).max(32),
});
export type LocalMcpRegistration = z.infer<typeof localMcpRegistration>;

export const LOCAL_MCP_SESSION_DEADLINE_MS = 15 * 60_000;
export const LOCAL_MCP_SEND_DEADLINE_MS = 30_000;
