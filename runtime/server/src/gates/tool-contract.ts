/**
 * The Tool Gate's wire format: the routes the loop calls on the gates
 * service for remote MCP servers. Like the model call route (`contract.ts`): same
 * optional Tenant header, bodies published in `@nylorun/core/harness-api`.
 *
 * Credentials. A session's MCP requests carry its run token, and the gate takes the
 * session from it: `server.sessionId` is then absent (or the token's). Core's credential
 * (`NYLORUN_GATES_TOKEN`) is accepted too, for requests made outside a run, and then
 * `server.sessionId` names the session.
 *
 * Remote MCP. The gate holds the connection and the vault credential; the loop names the
 * server, never a URL or a credential, and the gate finds it in the session's pinned manifest.
 * - `POST /nylorun/v1/mcp/connect` `{server}`: opens the server's connection (vault
 *   authorization included), or keeps the open one. Its result is `{instructions}` when the
 *   server gave instructions at `initialize` (for the note on its deferred tools), else
 *   `null`.
 * - `POST /nylorun/v1/mcp/list` `{server, cursor?}`: one page of `tools/list`.
 * - `POST /nylorun/v1/tool-calls` `{server, effectId, name, arguments}`: one
 *   `tools/call`. With an `Idempotency-Key` (the effect id) the call outlives its client and runs
 *   once; a re-send joins it or gets its outcome.
 * - `POST /nylorun/v1/tool-calls/{key}/cancel`: aborts a keyed call; `204` either way, `403
 *   gate_forbidden` for another session's call under a run token.
 * - `POST /nylorun/v1/mcp/close` `{server}`: closes the server's connection; `204`.
 * Each answers `200 {ok: true, result}` or `200 {ok: false, error}`: an MCP failure is an
 * answer, not a gate error. A tool call's failure is coded (`error.failure`), and neither
 * a result nor a failure carries a credential value the gate sent. An answer past the
 * Tenant's Runtime limit `toolAnswerBytes` (default 8 MiB), which also caps the bodies the gate
 * reads, is `mcp.too-large`; the harness shapes
 * what fits into a result the model can take (`shapeToolOutcome`, protocol 15). The tool-calls
 * body names the tool by its identity: the server (`{agentId?, serverName}`) and the server's
 * own name for the tool (`name`). A keyed call whose earlier attempt was
 * lost with the gateway runs again under the same key; one another gateway process holds
 * answers `{ok: false, error: {uncertain: true}}`, and the caller sends it again.
 *
 * HTTP tools are no longer supported. `POST /nylorun/v1/http-calls` `{tool, effectId, turnId,
 * input}`, which called one, still reads its body and checks its credential, and answers
 * `200 {ok: true, result: {kind: "failed", code: "tool.unavailable", message}}` without sending
 * anything: the message says to serve the tool from a remote MCP server.
 */
import type { McpCallFailure } from "../shared/mcp/connect.js";

export {
  HTTP_CALLS_PATH,
  HttpCallBodySchema,
  MCP_CLOSE_PATH,
  MCP_CONNECT_PATH,
  MCP_LIST_PATH,
  McpListBodySchema,
  McpServerBodySchema,
  McpServerRefSchema,
  TOOL_CALLS_PATH,
  ToolCallBodySchema,
  type HttpCallBody,
  type ToolCallBody,
} from "@nylorun/core/harness-api";

/** Why an MCP request failed, as the loop's diagnostics read it (`shared/mcp/connect.ts`). */
export interface McpGateError {
  readonly message: string;
  /** The MCP SDK's error code, an HTTP status for transport errors (401 for a refused token). */
  readonly code?: number;
  /** The vault credentials a refused authorization names. */
  readonly credentialIds?: readonly string[];
  /** Not answered here: another gateway process holds the keyed call. Send it again. */
  readonly uncertain?: boolean;
  /**
   * How the request failed, coded: the loop's `McpCallFailed`, which a tool call
   * turns into a failed outcome the model sees (`mcp.lost` included). `credential_rejected` for a
   * `401`, with the server. Its message has no credential value in it.
   */
  readonly failure?: McpCallFailure;
}

export type McpAnswer<T> =
  | {
      readonly ok: true;
      readonly result: T;
      /** A `tools/call`'s: how many credential values its result echoed, replaced. */
      readonly redacted?: number;
    }
  | { readonly ok: false; readonly error: McpGateError };
