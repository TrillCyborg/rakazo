import { fileURLToPath } from "node:url";
import { deferred } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import type { HostComputerFrame } from "../../computers/host/host-computer-protocol.js";
import type {
  UserDeviceGateway,
  UserDeviceRequest,
} from "../../computers/host/user-device-protocol.js";
import { isLocalMcpRequest } from "../../computers/host/user-device-protocol.js";
import { UserDeviceOfflineError } from "../../devices/transport/desktop-forwarding.js";
import { McpSession } from "../mcp-transport.js";
import type { LocalMcpServerConfig } from "./local-mcp-host.js";
import { createLocalMcpHost, localMcpFingerprint } from "./local-mcp-host.js";
import { LocalMcpTransport } from "./local-mcp-transport.js";

const SECRET = "sk-test-not-a-real-value";
const echo: LocalMcpServerConfig = {
  command: process.execPath,
  args: [fileURLToPath(new URL("./local-mcp-echo-server.test-support.mjs", import.meta.url))],
  env: { ECHO_TOKEN: SECRET },
};

/**
 * The desktop's relay behind an in-process stand-in for the device socket: requests reach the
 * host as the device client hands them over, and every byte that crosses is kept.
 */
function connectedComputer(approved = true) {
  const host = createLocalMcpHost({
    servers: async () => ({ echo }),
    approved: async (name, fingerprint) =>
      approved && fingerprint === localMcpFingerprint(name, echo),
  });
  const wire: string[] = [];
  const open = new Set<(error: Error) => void>();
  let online = true;
  const gateway = {
    async *request<T>(_userId: string, request: UserDeviceRequest, signal: AbortSignal) {
      if (!online) throw new UserDeviceOfflineError();
      if (!isLocalMcpRequest(request)) throw new Error("unexpected request");
      wire.push(JSON.stringify(request));
      const frames: HostComputerFrame<unknown>[] = [];
      let wake = deferred();
      let lost: Error | undefined;
      const fail = (error: Error) => {
        lost = error;
        wake.resolve();
      };
      open.add(fail);
      const stop = new AbortController();
      signal.addEventListener(
        "abort",
        () => {
          stop.abort();
          wake.resolve();
        },
        { once: true },
      );
      void host.handle(
        request,
        async (frame) => {
          wire.push(JSON.stringify(frame));
          frames.push(frame);
          wake.resolve();
        },
        stop.signal,
      );
      try {
        for (;;) {
          const frame = frames.shift();
          if (!frame) {
            if (lost) throw lost;
            if (signal.aborted) return;
            await wake.promise;
            wake = deferred();
            continue;
          }
          if ("error" in frame) throw new Error(frame.error);
          if ("done" in frame) return;
          if ("value" in frame) yield frame.value as T;
        }
      } finally {
        open.delete(fail);
        stop.abort();
      }
    },
  } as Pick<UserDeviceGateway, "request"> as UserDeviceGateway;
  return {
    gateway,
    wire,
    /** The desktop's socket closes: its processes stop and every request in flight fails. */
    disconnect() {
      online = false;
      host.close();
      for (const fail of open) fail(new Error("Your computer disconnected"));
    },
  };
}

async function sessionOn(gateway: UserDeviceGateway) {
  const session = new McpSession({ name: "test" });
  await session.connectTransport(
    new LocalMcpTransport(gateway, { userId: "u1", deviceId: "d1", server: "echo", botId: "b1" }),
    { timeoutMs: 20_000 },
  );
  return session;
}

describe("local MCP over the user-device channel", () => {
  it("lists and calls a server's tools on the user's computer", async () => {
    const { gateway } = connectedComputer();
    const session = await sessionOn(gateway);
    try {
      const { tools } = await session.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["echo"]);
      const result = await session.callTool("echo", { text: "hello" });
      expect(result.content).toEqual([{ type: "text", text: "hello" }]);
    } finally {
      await session.close();
    }
  });

  it("never sends a server's environment values across the channel", async () => {
    const { gateway, wire } = connectedComputer();
    const session = await sessionOn(gateway);
    try {
      await session.callTool("echo", { text: "hello" });
    } finally {
      await session.close();
    }
    expect(wire.length).toBeGreaterThan(0);
    expect(wire.join("\n")).not.toContain(SECRET);
  });

  it("refuses to start a server whose launch was not approved", async () => {
    const { gateway } = connectedComputer(false);
    await expect(sessionOn(gateway)).rejects.toThrow("is not approved on this computer");
  });

  it("offers nothing while the computer is offline", async () => {
    const { gateway, disconnect } = connectedComputer();
    disconnect();
    await expect(sessionOn(gateway)).rejects.toBeInstanceOf(UserDeviceOfflineError);
  });

  it("fails a call in flight when the computer disconnects", async () => {
    const { gateway, disconnect } = connectedComputer();
    const session = await sessionOn(gateway);
    try {
      await session.listTools();
      const call = session.callTool("echo", { text: "hello" });
      disconnect();
      await expect(call).rejects.toThrow();
      await vi.waitFor(() => expect(session.open).toBe(false));
    } finally {
      await session.close();
    }
  });
});
