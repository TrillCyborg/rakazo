import path from "node:path";
import type {
  LocalMcpHostOptions,
  LocalMcpServerConfig,
} from "@rakazo/adapters/user-device-client";
import { localMcpConfig, localMcpFingerprint } from "@rakazo/adapters/user-device-client";
import { bestEffort } from "@rakazo/logging";
import { readPrivateFile, writePrivateFile } from "../setup/setup-store.js";

/** The servers this computer runs, in the shape Claude Desktop's config uses. */
export const LOCAL_MCP_CONFIG_FILE = "local-mcp.json";
const APPROVALS_FILE = "local-mcp-approvals.json";
const MAX_FILE_BYTES = 256 * 1024;

/** Approved launches by server origin, then account, then server name. */
type Approvals = Record<string, Record<string, Record<string, string>>>;

export async function readLocalMcpServers(
  userDataDir: string,
): Promise<Record<string, LocalMcpServerConfig>> {
  const text = await readPrivateFile(path.join(userDataDir, LOCAL_MCP_CONFIG_FILE), MAX_FILE_BYTES);
  if (text === null) return {};
  try {
    return localMcpConfig.parse(JSON.parse(text)).mcpServers;
  } catch {
    // Never echo the file: it holds the servers' environment.
    return {};
  }
}

/** A launch as a shell line, with variable names but never their values. */
export function localMcpLaunchLine(server: LocalMcpServerConfig): string {
  const quote = (value: string) =>
    /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
  const env = Object.keys(server.env)
    .sort()
    .map((name) => `${name}=…`);
  const line = [...env, quote(server.command), ...server.args.map(quote)].join(" ");
  return server.cwd ? `cd ${quote(server.cwd)} && ${line}` : line;
}

/**
 * Local MCP servers for the desktop's paired servers. A server runs only once the person approved
 * its exact launch for that Rakazo server and account; a changed launch asks again, and a server
 * removed from the config is unregistered on the next connection so nothing can start it.
 */
export function createLocalMcpAccess(deps: {
  userDataDir: string;
  /** The native approval. Resolves true only when the person clicks Allow. */
  confirm: (host: string, name: string, launch: string) => Promise<boolean>;
}) {
  const file = path.join(deps.userDataDir, APPROVALS_FILE);
  let saving = Promise.resolve();

  async function readApprovals(): Promise<Approvals> {
    try {
      const text = await readPrivateFile(file, MAX_FILE_BYTES);
      const value = text === null ? null : (JSON.parse(text) as unknown);
      return value && typeof value === "object" ? (value as Approvals) : {};
    } catch {
      return {};
    }
  }

  function update(change: (approvals: Approvals) => void) {
    const next = saving.then(async () => {
      const approvals = await readApprovals();
      change(approvals);
      await writePrivateFile(file, JSON.stringify(approvals));
    });
    saving = bestEffort("save local MCP approvals", next).then(() => undefined);
    return next;
  }

  return {
    host(origin: string, userId: string): LocalMcpHostOptions {
      return {
        servers: () => readLocalMcpServers(deps.userDataDir),
        async approved(name, fingerprint) {
          await saving;
          return (await readApprovals())[origin]?.[userId]?.[name] === fingerprint;
        },
      };
    },

    /** Asks about each new or changed server, then returns the approved names to register. */
    async approve(origin: string, userId: string): Promise<string[]> {
      const servers = await readLocalMcpServers(deps.userDataDir);
      const known = (await readApprovals())[origin]?.[userId] ?? {};
      // A declined launch is kept as `!fingerprint`, so it is not asked about again until it changes.
      const answers: Record<string, string> = {};
      for (const [name, server] of Object.entries(servers)) {
        const fingerprint = localMcpFingerprint(name, server);
        if (known[name] === fingerprint || known[name] === `!${fingerprint}`)
          answers[name] = known[name];
        else
          answers[name] = (await deps.confirm(
            new URL(origin).host,
            name,
            localMcpLaunchLine(server),
          ))
            ? fingerprint
            : `!${fingerprint}`;
      }
      // Servers removed from the config lose their answer.
      await update((approvals) => {
        approvals[origin] = { ...approvals[origin], [userId]: answers };
      });
      return Object.entries(answers)
        .filter(([, answer]) => !answer.startsWith("!"))
        .map(([name]) => name);
    },
  };
}

export type LocalMcpAccess = ReturnType<typeof createLocalMcpAccess>;
