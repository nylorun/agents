/**
 * What an operator may tune of the shared code. The defaults are here; a Runtime with a
 * configuration of its own sets others once, when its process starts.
 */
import type { Effort } from "./model/effort.js";
import type { OutboundTlsProfile } from "./tls-profile.js";

export interface SharedTuning {
  /** The most `tools/list` pages one MCP server's listing reads. */
  readonly mcpListPages: number;
  /** How much of an MCP connection's error message its discovery diagnostic keeps. */
  readonly mcpDiagnosticChars: number;
  /** How long an MCP connection may sit unused. */
  readonly mcpIdleMs: number;
  /** How long one of the Runtime's own commands in a sandbox may take. */
  readonly helperCommandTimeoutMs: number;
  /** The shortest credential value scrubbed from what a tool, a command or a model returns. */
  readonly scrubMinChars: number;
  /** AGENTS.md: the most bytes of one file and of one call's files, and the folders looked in. */
  readonly agentsMdFileBytes: number;
  readonly agentsMdCallBytes: number;
  readonly agentsMdFolders: number;
  /** The reasoning effort of a call that names none, and the highest any call is sent at. */
  readonly effortDefault: Effort;
  readonly effortMax: Effort;
  /** The TLS of a request to a developer's URL. */
  readonly outboundProfile: OutboundTlsProfile;
}

export const DEFAULT_SHARED_TUNING: SharedTuning = {
  mcpListPages: 100,
  mcpDiagnosticChars: 500,
  mcpIdleMs: 15 * 60_000,
  helperCommandTimeoutMs: 60_000,
  scrubMinChars: 8,
  agentsMdFileBytes: 32 * 1024,
  agentsMdCallBytes: 64 * 1024,
  agentsMdFolders: 32,
  effortDefault: "medium",
  effortMax: "max",
  outboundProfile: "compatible",
};

let current = DEFAULT_SHARED_TUNING;

/** Read where a value is used, never kept, so what the process was started with applies. */
export const sharedTuning = (): SharedTuning => current;

export function useSharedTuning(tuning: SharedTuning): void {
  current = tuning;
}
