import type { ModelAdapter } from "@nylorun/core/define";
import type { ModelDescriptor } from "@nylorun/core/harness-api";
import type { PromptGcState } from "../loop/compaction/mask.js";
import type { FileContext } from "../loop/model/files.js";
import type { InputEvent, MessageInput, TranscriptEntry } from "@nylorun/core/define";
import type { ObserveEvent } from "@nylorun/core/define";
import type { JsonObject, JsonValue, Tripwire } from "@nylorun/core/define";
import type {
  AgentRef,
  RequiredInteraction,
  ToolExecutionResume,
  ToolOutcome,
  ToolResult,
} from "@nylorun/core/define";

export type ExecutionInput =
  | MessageInput
  | InputEvent
  /**
   * Messages that waited in the session's queue while a turn ran (protocol 17): one turn takes
   * them all, each its own user message, in order.
   */
  | { readonly kind: "messages"; readonly messages: readonly MessageInput[] }
  | { readonly kind: "continue" }
  | {
      readonly kind: "settle";
      readonly invocationId: string;
      readonly outcome: Extract<ToolOutcome, { kind: "completed" | "failed" | "denied" }>;
    }
  | {
      readonly kind: "wait-resolve";
      readonly waitId: string;
      readonly value?: JsonValue;
    };

/** Portable reference to deployed code. Applications must preserve this value intact. */
export interface ToolReference {
  readonly toolName: string;
  readonly descriptor: {
    readonly name: string;
    readonly description?: string;
    readonly inputSchema: JsonObject;
    readonly outputSchema?: JsonObject;
  };
}

export interface SavedToolCall {
  readonly callId: string;
  readonly invocationId: string;
  readonly toolName: string;
  readonly args: JsonValue;
  readonly rawArgs: JsonValue;
  readonly reference: ToolReference;
  readonly status: "pending" | "active" | "settled" | "interaction" | "deferred";
  readonly result?: ToolResult;
  readonly interaction?: RequiredInteraction;
  readonly interactionPhase?: "before" | "execute";
  readonly resume?: ToolExecutionResume;
  readonly token?: JsonValue;
  /** Optional wait metadata for H6 durable waits. */
  readonly wait?: {
    readonly kind: "ask" | "approve" | "sleep" | "waitFor";
    readonly waitId: string;
    readonly name?: string;
  };
}

export interface ExecutionPlan {
  readonly turnId: string;
  readonly stepId: string;
  readonly stepNumber: number;
  readonly order: readonly { readonly callId: string; readonly toolName: string }[];
  readonly immediate: readonly ToolResult[];
  readonly calls: readonly SavedToolCall[];
}

/** The turn in flight, kept across a segment rollover or a crash. Cleared when the turn ends. */
export interface TurnState {
  readonly turnId: string;
}

/** Versioned continuation data, not a live execution object. */
export interface ExecutionState {
  readonly version: 1;
  readonly agentId: string;
  /** Definition binding — required for resume. Optional on legacy states. */
  readonly manifestHash?: string;
  readonly executionId: string;
  readonly outputContract?: JsonObject;
  readonly revision: number;
  readonly turnCount: number;
  readonly transcript: readonly TranscriptEntry[];
  readonly status: "ready" | "active" | "completed" | "paused" | "cancelled" | "failed";
  readonly plan?: ExecutionPlan;
  /** Abandoned actions retained for reconciliation, never automatically dispatched. */
  readonly cancelledCalls?: readonly SavedToolCall[];
  /** The current turn; present only while a turn continues in a later segment. */
  readonly turn?: TurnState;
  /**
   * Durable session memory (tools write via `ctx.state`).
   * Runtime persists this with the checkpoint.
   */
  readonly state?: JsonObject;
  /**
   * Which of the session's MCP tools our engine defers (`McpLayout`), decided once for
   * the facts whose hash it names and kept while they stay the same.
   */
  readonly mcpLayout?: { readonly factsHash: string; readonly deferred: readonly string[] };
  /**
   * Text our engine keeps at the head of the conversation, after the instructions: the Agent's
   * memory index, pinned at the session's first turn so the prompt's prefix stays
   * the same. A compaction drops it, and the next segment pins the index of that moment.
   */
  readonly pinned?: readonly string[];
  /** Timestamp of the most recent completed model step (ms since epoch), for idle cache expiry cleanup. */
  readonly lastModelCallAt?: number;
  /** Monotonic prompt cleanup boundaries for cold-cache collapse and observation masking. */
  readonly promptGc?: PromptGcState;
}

export type ExecutionEvent = (
  | ObserveEvent
  | {
      readonly type:
        | "execution.completed"
        | "execution.paused"
        | "execution.cancelled"
        | "execution.failed"
        | "observation.failed";
      readonly attributes?: JsonObject;
    }
) & {
  readonly executionId: string;
  readonly sequence: number;
  readonly runId: string;
  /** Set on events forwarded from an agent used as a tool. */
  readonly agent?: AgentRef;
};

export interface RunOptions<Info = unknown> {
  readonly state?: ExecutionState;
  readonly input: ExecutionInput;
  readonly onModelCall: ModelAdapter;
  readonly info?: Info;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: ExecutionEvent) => void | Promise<void>;
  readonly record?: (state: ExecutionState) => void | Promise<void>;
  /**
   * The model the calls use (`turn.start.model`, protocol 15): its window budgets the prompt
   * before any answer reports one.
   */
  readonly model?: ModelDescriptor;
  /**
   * How the turn's files reach the model (`representFiles`): the model, the Runtime limits and
   * the run's artifact reads. Without it every file goes as its media part.
   */
  readonly files?: FileContext;
}

export type RunResult<Output = string> =
  | { readonly status: "completed"; readonly state: ExecutionState; readonly output: Output }
  | {
      readonly status: "paused";
      readonly state: ExecutionState;
      readonly pending: readonly SavedToolCall[];
    }
  | { readonly status: "cancelled"; readonly state: ExecutionState }
  | { readonly status: "failed"; readonly state: ExecutionState; readonly error: Tripwire }
  /**
   * A durable segment ended at a step boundary so the turn continues in a new segment
   *. The state is mid-turn; resume it with `{ kind: "continue" }`.
   */
  | { readonly status: "yielded"; readonly state: ExecutionState };
