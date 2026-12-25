/** The agent's MCP servers, each reached with its own key, which the harness never holds. */
import { openMcpServer } from "../../server/src/shared/mcp/connect.js";
import { McpPool, findServer, type McpServerRef } from "../../server/src/shared/mcp/pool.js";
import { RUNTIME_LIMIT_DEFAULTS } from "@nylorun/core/contracts";
import type { SessionState } from "./log.js";
import type { Keys } from "./settings.js";

/** `headers` with each `${NAME}` as its key; a missing key is an error that names it. */
export function fillHeaders(headers: Readonly<Record<string, string>>, keys: Keys): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name.toLowerCase(),
      value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key: string) => {
        if (!keys[key]) throw new Error(`No key ${key}: set it in .env`);
        return keys[key]!;
      }),
    ]),
  );
}

export const openMcp = (keys: Keys, stateOf: (sessionId: string) => SessionState): McpPool =>
  new McpPool({
    openRemote({ sessionId, agentId, serverName }: McpServerRef) {
      const { manifest, headers: declared } = stateOf(sessionId);
      const { server } = findServer(manifest, agentId, serverName)!;
      return openMcpServer({
        server,
        errorExcerptChars: RUNTIME_LIMIT_DEFAULTS.errorExcerptChars,
        authorize: async () => {
          const headers = declared[server.url];
          return headers ? { status: "authorized", url: server.url, headers: fillHeaders(headers, keys) } : { status: "unauthenticated", url: server.url, headers: {} };
        },
      });
    },
  });
