/**
 * What a model call's input was made of (`PromptParts`), estimated by the meter from the call the
 * gate sent. Providers report one input total, so each part is measured in characters (a file or
 * image at a fixed size), and the parts are scaled so they add up to the input the provider
 * reported. The estimate costs string lengths only: no tokenizer runs.
 */
import type { PromptParts } from "@nylorun/core/contracts";
import type { PromptContentPart, PromptItem, RuntimeModelCall } from "../contracts.js";

/** What one file or image in the prompt counts as, in characters (1,600 tokens at 4 a token). */
export const MEDIA_CHARS = 6_400;

/** The first line of a compaction's summary message (the harness's `summaryPrompt`). */
const SUMMARY_LEAD = "Earlier parts of this conversation were summarized to fit the context window.";

type Part = keyof PromptParts;
const PARTS: readonly Part[] = ["instructions", "tools", "messages", "toolOutputs", "files", "summary", "context"];

/**
 * The parts of `call`'s input, scaled to `inputTokens` (uncached, read from cache and written to
 * it, together); undefined when the provider reported no input or the call holds nothing to
 * measure.
 */
export function promptParts(call: RuntimeModelCall, inputTokens: number): PromptParts | undefined {
  if (!Number.isFinite(inputTokens) || inputTokens <= 0) return undefined;
  const chars = Object.fromEntries(PARTS.map((part) => [part, 0])) as Record<Part, number>;
  for (const item of call.prompt ?? []) measureItem(item, chars);
  for (const tool of call.tools ?? []) chars.tools += safeLength(tool);
  const total = PARTS.reduce((sum, part) => sum + chars[part], 0);
  if (total <= 0) return undefined;
  return scaled(chars, total, Math.round(inputTokens));
}

function measureItem(item: PromptItem, chars: Record<Part, number>): void {
  switch (item.kind) {
    case "instructions":
      addContent(item.content, chars, "instructions");
      return;
    case "tool-result":
      addContent(item.content, chars, "toolOutputs");
      return;
    case "context":
      addContent(item.content, chars, "context");
      return;
    case "message": {
      const summary = item.role === "user" && item.content.some((part) => part.type === "text" && part.text.startsWith(SUMMARY_LEAD));
      addContent(item.content, chars, summary ? "summary" : "messages");
      return;
    }
  }
}

/** Text and tool calls count toward `into`; files and images always toward `files`. */
function addContent(content: readonly PromptContentPart[], chars: Record<Part, number>, into: Part): void {
  for (const part of content) {
    switch (part.type) {
      case "text":
      case "reasoning":
        chars[into] += part.text.length;
        break;
      case "tool-call":
        chars[into] += part.name.length + safeLength(part.args);
        break;
      case "media":
        chars.files += MEDIA_CHARS;
        break;
    }
  }
}

function safeLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

/**
 * `chars` scaled to `target` whole tokens that add up to it exactly: each part rounded down, and
 * the tokens left over given to the parts with the largest remainders.
 */
function scaled(chars: Record<Part, number>, total: number, target: number): PromptParts {
  const exact = PARTS.map((part) => ({ part, value: (chars[part] / total) * target }));
  const out = Object.fromEntries(exact.map(({ part, value }) => [part, Math.floor(value)])) as Record<Part, number>;
  let left = target - PARTS.reduce((sum, part) => sum + out[part], 0);
  for (const { part } of [...exact].sort((a, b) => (b.value % 1) - (a.value % 1))) {
    if (left <= 0) break;
    out[part] += 1;
    left -= 1;
  }
  return out;
}
