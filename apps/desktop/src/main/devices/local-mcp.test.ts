import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { localMcpFingerprint } from "@rakazo/adapters/user-device-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalMcpAccess, LOCAL_MCP_CONFIG_FILE, localMcpLaunchLine } from "./local-mcp.js";

const ORIGIN = "https://rakazo.example.test";
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(answer: boolean) {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "rakazo-local-mcp-"));
  dirs.push(userDataDir);
  const configure = (servers: Record<string, unknown>) =>
    writeFile(
      path.join(userDataDir, LOCAL_MCP_CONFIG_FILE),
      JSON.stringify({ mcpServers: servers }),
    );
  const confirm = vi.fn(async () => answer);
  return { configure, confirm, access: createLocalMcpAccess({ userDataDir, confirm }) };
}

const files = {
  command: "npx",
  args: ["-y", "files-server", "/tmp/my files"],
  env: { TOKEN: "x" },
};

describe("local MCP servers on the desktop", () => {
  it("shows the launch with variable names and never their values", () => {
    expect(localMcpLaunchLine({ ...files, env: { TOKEN: "sk-secret" }, cwd: "/work" })).toBe(
      "cd /work && TOKEN=… npx -y files-server '/tmp/my files'",
    );
  });

  it("runs only the exact launch the person approved for that account", async () => {
    const { configure, confirm, access } = await setup(true);
    await configure({ files });
    expect(await access.approve(ORIGIN, "u1")).toEqual(["files"]);
    expect(await access.approve(ORIGIN, "u1")).toEqual(["files"]);
    expect(confirm).toHaveBeenCalledTimes(1);
    const fingerprint = localMcpFingerprint("files", { ...files, cwd: undefined });
    expect(await access.host(ORIGIN, "u1").approved("files", fingerprint)).toBe(true);
    expect(await access.host(ORIGIN, "u2").approved("files", fingerprint)).toBe(false);

    await configure({ files: { ...files, args: ["-y", "other-server"] } });
    expect(await access.host(ORIGIN, "u1").approved("files", fingerprint)).toBe(true);
    await access.approve(ORIGIN, "u1");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(await access.host(ORIGIN, "u1").approved("files", fingerprint)).toBe(false);
  });

  it("forgets a server removed from the config", async () => {
    const { configure, access } = await setup(true);
    await configure({ files });
    await access.approve(ORIGIN, "u1");
    await configure({});
    expect(await access.approve(ORIGIN, "u1")).toEqual([]);
    const fingerprint = localMcpFingerprint("files", { ...files, cwd: undefined });
    expect(await access.host(ORIGIN, "u1").approved("files", fingerprint)).toBe(false);
  });

  it("does not ask again about a declined launch until it changes", async () => {
    const { configure, confirm, access } = await setup(false);
    await configure({ files });
    expect(await access.approve(ORIGIN, "u1")).toEqual([]);
    expect(await access.approve(ORIGIN, "u1")).toEqual([]);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
