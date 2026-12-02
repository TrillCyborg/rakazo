import type { UserDeviceSummary } from "@rakazo/contracts";
import { z } from "zod";
import type { LocalMcpRequest } from "../../mcp/device/local-mcp-protocol.js";
import {
  LOCAL_MCP_SEND_DEADLINE_MS,
  LOCAL_MCP_SESSION_DEADLINE_MS,
  localMcpRequest,
} from "../../mcp/device/local-mcp-protocol.js";
import type { HostComputerRequest } from "./host-computer-protocol.js";
import { hostComputerDeadlineMs, hostComputerRequest } from "./host-computer-protocol.js";

export const userDeviceRevokeReason = z.enum(["session-ended"]);
/** Carries the revoke reason on a refused connection, which has no message to put it in. */
export const USER_DEVICE_REVOKED_HEADER = "x-rakazo-device-revoked";
export type UserDeviceRevokeReason = z.infer<typeof userDeviceRevokeReason>;

/** Everything the server asks a desktop: work on this computer, or its local MCP servers. */
export const userDeviceRequest = z.union([hostComputerRequest, localMcpRequest]);
export type UserDeviceRequest = HostComputerRequest | LocalMcpRequest;

export function isLocalMcpRequest(request: UserDeviceRequest): request is LocalMcpRequest {
  return request.method === "mcpSession" || request.method === "mcpSend";
}

export function userDeviceDeadlineMs(request: UserDeviceRequest) {
  if (request.method === "mcpSession") return LOCAL_MCP_SESSION_DEADLINE_MS;
  if (request.method === "mcpSend") return LOCAL_MCP_SEND_DEADLINE_MS;
  return hostComputerDeadlineMs(request);
}

export const userDeviceServerMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("request"),
    id: z.string().min(1).max(64),
    request: userDeviceRequest,
  }),
  z.object({ type: z.literal("cancel"), id: z.string().min(1).max(64) }),
  // "session-ended": the sign-in that paired it ended, so the next sign-in pairs again.
  z.object({ type: z.literal("revoked"), reason: userDeviceRevokeReason.optional() }),
]);

/** One HostComputerFrame per message, tagged with the request id. */
export const userDeviceClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("frame"), id: z.string().min(1).max(64), frame: z.unknown() }),
]);
export type UserDeviceClientMessage = z.infer<typeof userDeviceClientMessage>;

export interface UserDevice {
  deviceId: string;
  name: string;
  platform: string;
  /** Only its screen is offered: commands there already run as the bot's own computer. */
  screenOnly?: boolean;
}

export type UserComputerSummary = UserDeviceSummary & Pick<UserDevice, "screenOnly">;

/** How runs reach the requesting user's connected device, from any API or worker process. */
export interface UserDeviceGateway {
  /** The earliest-paired connected computer when omitted; an explicit unavailable id never falls back. */
  connected(userId: string, deviceId?: string): Promise<UserDevice | null>;
  /** Paired, allowed computers, including connection status and the omitted-id binding. */
  list(userId: string): Promise<UserComputerSummary[]>;
  /** When the oldest device still paired was paired, connected or not; null when none is. */
  pairedSince(userId: string): Promise<Date | null>;
  /**
   * Streams HostComputerFrame values for one request. Throws when the device is offline,
   * revoked, or disconnects mid-request; a command is never retried after a lost response.
   * Pass `deviceId` to keep every request of one operation on the same computer.
   */
  request<T>(
    userId: string,
    request: UserDeviceRequest,
    signal: AbortSignal,
    deviceId?: string,
  ): AsyncIterable<T>;
}
