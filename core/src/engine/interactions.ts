/**
 * What a call of `ask` or `request_connection` (`nylorun-interactions`) asks a person, and what it
 * answers once they answered: one implementation for every place that serves the tools, the
 * Runtime (the `runtime` operations of the same names) and our harness (a `harness` call of a turn
 * that started before the Runtime served them), so both ask and answer alike.
 *
 * A call waits on an interaction of kind `response` whose `metadata` says what it is: `{ kind:
 * "question", choices?, why? }` for `ask`, which the A2A server shows as a question
 * (`TASK_STATE_INPUT_REQUIRED`); `{ kind: "connection", app, reason }` for `request_connection`,
 * shown as kind `connection`. The answer (`respond`) settles it: `Answer: <value>`; `Connected:
 * <app>` when the value is `true` or `{ connected: true }`, `Not connected: <app>` otherwise.
 *
 * Long input is cut, never refused: a question at `ASK_LIMITS.questionChars`, a reason at
 * `whyChars`, each choice at `choiceChars` and at most `choices` of them; an app at
 * `CONNECTION_LIMITS.appChars` and a reason at `reasonChars`. Each cut ends in `…`.
 */
import { cut } from "./plan.js";
import { ASK_LIMITS, CONNECTION_LIMITS } from "./tools.js";

/** What a call asks a person: the interaction's prompt and metadata (kind `response`). */
export interface PersonRequest {
  readonly prompt: string;
  readonly metadata: { readonly kind: "question" | "connection" } & Readonly<Record<string, unknown>>;
}

/** A call whose input asks nothing: the failed outcome the model reads. */
export interface InvalidRequest {
  readonly kind: "failed";
  readonly code: "ask.invalid_input" | "connection.invalid_input";
  readonly message: string;
}

/** What a call of `ask` asks, cut to the limits, or why its input asks nothing. */
export function questionOf(input: unknown): PersonRequest | InvalidRequest {
  const { question, choices, why } = (input ?? {}) as { question?: unknown; choices?: unknown; why?: unknown };
  const asked = typeof question === "string" ? question.trim() : "";
  if (asked === "") return { kind: "failed", code: "ask.invalid_input", message: "Give question, what you need to know." };
  const picks = Array.isArray(choices)
    ? choices
        .filter((choice): choice is string => typeof choice === "string" && choice.trim() !== "")
        .slice(0, ASK_LIMITS.choices)
        .map((choice) => cut(choice.trim(), ASK_LIMITS.choiceChars))
    : [];
  const reason = typeof why === "string" && why.trim() !== "" ? cut(why.trim(), ASK_LIMITS.whyChars) : undefined;
  return {
    prompt: cut(asked, ASK_LIMITS.questionChars),
    metadata: {
      kind: "question",
      ...(picks.length > 0 ? { choices: picks } : {}),
      ...(reason === undefined ? {} : { why: reason }),
    },
  };
}

/** What a call of `request_connection` asks, cut to the limits, or why its input asks nothing. */
export function connectionOf(input: unknown): (PersonRequest & { readonly app: string }) | InvalidRequest {
  const { app, reason } = (input ?? {}) as { app?: unknown; reason?: unknown };
  const named = typeof app === "string" ? app.trim() : "";
  const why = typeof reason === "string" ? reason.trim() : "";
  if (named === "" || why === "")
    return {
      kind: "failed",
      code: "connection.invalid_input",
      message: "Give app, the app to connect, and reason, why you need it.",
    };
  const cutApp = cut(named, CONNECTION_LIMITS.appChars);
  const cutReason = cut(why, CONNECTION_LIMITS.reasonChars);
  return {
    app: cutApp,
    prompt: `Connect ${cutApp}: ${cutReason}`,
    metadata: { kind: "connection", app: cutApp, reason: cutReason },
  };
}

/** True when `request` is a call's input that asks nothing. */
export function isInvalidRequest(request: PersonRequest | InvalidRequest): request is InvalidRequest {
  return (request as InvalidRequest).kind === "failed";
}

/** What `ask` answers with the person's `value`: a string as it is, `{ answer }`'s text, else JSON. */
export function questionAnswerOf(value: unknown): string {
  if (typeof value === "string") return `Answer: ${value}`;
  if (typeof value === "object" && value !== null && typeof (value as { answer?: unknown }).answer === "string")
    return `Answer: ${(value as { answer: string }).answer}`;
  return `Answer: ${JSON.stringify(value ?? null)}`;
}

/** Whether an answer says the app is connected: `true`, or `{ connected: true }`. */
export function connectedIn(value: unknown): boolean {
  if (value === true) return true;
  return typeof value === "object" && value !== null && (value as { connected?: unknown }).connected === true;
}

/** What `request_connection` for `app` answers with the person's `value`. */
export function connectionAnswerOf(app: string, value: unknown): string {
  return connectedIn(value) ? `Connected: ${app}` : `Not connected: ${app}`;
}
