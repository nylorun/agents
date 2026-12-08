/**
 * A flow's turn in flight across the upgrade that moved the flow engine from our harness into the
 * Runtime replays byte for byte. `__fixtures__/flow-3-journal.json` was recorded from our harness's
 * flow engine (`runFlowDurable` of `@nylorun/harness/run`, the last version that ran flows): three
 * flows (a chain with a Map, a nested flow agent and an HTTP stage; a Switch, a Loop with an
 * agent verifier and a Parallel; a Loop with an HTTP verifier), each run once on `flow-3` from
 * the same checkpoint, with every effect it asked for, the request hash the Harness API journaled
 * it under (`effectRequestHash`) and the value it settled with.
 *
 * The Runtime's engine asks for the same effects, under the same ids and hashes, from the same
 * checkpoint; and a workflow session the harness path left mid-turn, with its journal, resumes
 * through the Runtime's own host without drift, starting only the work that had not started.
 * HTTP tools are no longer supported: a flow reaching its HTTP stage or HTTP verifier fails
 * there, having asked for the same effects before it, and asks for nothing more.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createClient } from "@nylorun/agents";
import { Agent, type JsonValue, type WorkflowManifest } from "@nylorun/core/define";
import { effectRequestHash } from "@nylorun/core/harness-api";
import type { EffectResolution, HostEffect } from "@nylorun/harness/run";
import {
  createFlowCheckpoint,
  runFlowDurable,
  type FlowCheckpoint,
  type FlowHost,
} from "../../src/flows/index.js";
import type { ModelProvider } from "../../src/core/provider.js";
import { startTestTenant } from "../support/tenant.js";
import { deploy } from "../support/agents.js";
import { openFlowTurn, storeOf, type JournalRow } from "../support/flows.js";

interface Recorded {
  readonly effectId: string;
  readonly requestHash: string;
  readonly request: HostEffect;
  readonly value: JsonValue;
}

interface Journal {
  readonly manifest: WorkflowManifest;
  readonly checkpoint: FlowCheckpoint;
  readonly effects: readonly Recorded[];
  readonly status: string;
  readonly output: JsonValue;
}

const journals = JSON.parse(
  readFileSync(new URL("./__fixtures__/flow-3-journal.json", import.meta.url), "utf8"),
) as Record<"desk" | "routed" | "verified", Journal>;

describe("the Runtime's flow engine asks for what our harness's asked for", () => {
  it.each(Object.keys(journals) as (keyof typeof journals)[])("%s", async (name) => {
    const journal = journals[name];
    const { manifest } = journal;
    // The same checkpoint, field for field.
    const checkpoint = createFlowCheckpoint({
      manifest,
      sessionId: journal.checkpoint.sessionId,
      turnId: journal.checkpoint.turnId,
      input: journal.checkpoint.input,
    });
    expect(checkpoint).toEqual(journal.checkpoint);
    const values = new Map(journal.effects.map((effect) => [effect.effectId, effect.value]));
    const asked: { effectId: string; requestHash: string; request: unknown }[] = [];
    const settled = new Map<string, EffectResolution>();
    const host: FlowHost = {
      async resolveEffect(effect) {
        const known = settled.get(effect.effectId);
        if (known) return known;
        asked.push({
          effectId: effect.effectId,
          requestHash: effectRequestHash(effect),
          request: JSON.parse(JSON.stringify(effect)),
        });
        if (!values.has(effect.effectId)) throw new Error(`The harness never asked for ${effect.effectId}`);
        const resolution: EffectResolution = { status: "completed", outcome: { value: values.get(effect.effectId)! } };
        settled.set(effect.effectId, resolution);
        return resolution;
      },
    };
    const result = await runFlowDurable({ manifest, checkpoint, host });
    // The journals' only tool effects are an HTTP stage's and an HTTP verifier's.
    const http = journal.effects.findIndex((effect) => effect.request.kind === "tool");
    const before = http === -1 ? journal.effects : journal.effects.slice(0, http);
    expect(asked).toEqual(before.map(({ effectId, requestHash, request }) => ({ effectId, requestHash, request })));
    if (http === -1) {
      expect(result.status).toBe(journal.status);
      expect((result as { result?: { output?: unknown } }).result?.output).toEqual(journal.output);
    } else {
      expect(result.status).toBe("failed");
      const error = (result as { result?: { error?: { code: string; message: string } } }).result?.error;
      expect(error?.code).toBe(journal.effects[http]!.request.context?.role === "verify-http" ? "loop.verify-failed" : "tool.unavailable");
      expect(error?.message).toContain("HTTP tools are no longer supported");
    }
  });
});

const APP = "flow-replay-app-token-aaaaaaaaaaa";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** The leaves of `routed` answer as they did when the journal was recorded. */
const leaves = (async (effect: HostEffect) => {
  switch (effect.agentId) {
    case "judge":
      return { output: [{ type: "json", value: { pass: true } }] };
    default:
      return { output: [{ type: "text", text: `${effect.agentId} out` }] };
  }
}) as ModelProvider;

/** A row as the Harness API journaled it for a settled flow effect. */
const completed = (effect: Recorded): JournalRow => ({
  request: effect.request,
  requestHash: effect.requestHash,
  status: "completed",
  outcome: { value: effect.value },
});

/** Opens the turn `journal` left with its first `journaled` effects settled, and runs it to its end. */
async function resume(journal: Journal, journaled: number) {
  const runtime = await startTestTenant({ applicationKey: APP, modelProvider: leaves });
  cleanups.push(() => runtime.close());
  // The workspace the workflow session ran in.
  await deploy(runtime.url, runtime.headers(), Agent({ id: "host" }).instructions("Host the flow.").build());
  const sessionId = journal.checkpoint.sessionId;
  await openFlowTurn(runtime, {
    sessionId,
    agent: "host",
    manifest: journal.manifest,
    checkpoint: journal.checkpoint,
    rows: journal.effects.slice(0, journaled).map(completed),
  });
  const client = createClient({ url: runtime.url, key: runtime.applicationKey, tenant: runtime.tenantId });
  const events: { type: string; payload: any }[] = [];
  const ended = (async () => {
    for await (const event of client.session(sessionId).observe())
      if (event.sessionId === sessionId) {
        events.push({ type: event.type, payload: event.payload });
        if (event.type === "turn.completed" || event.type === "turn.failed") return;
      }
  })();
  await Promise.race([
    ended,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`no turn end: ${JSON.stringify(events)}`)), 15_000)),
  ]);
  const rows = await storeOf(runtime).tx((t) =>
    t.effectsForTurn<{ request: HostEffect; requestHash?: string }>(sessionId, journal.checkpoint.turnId),
  );
  const hashes = Object.fromEntries(
    rows.map((row) => [row.request.effectId, row.requestHash ?? effectRequestHash(row.request)]),
  );
  return { events, hashes };
}

describe("a workflow turn the harness path left mid-turn", { timeout: 30_000 }, () => {
  it("replays its journal up to its HTTP stage, fails there, and starts nothing again", async () => {
    const journal = journals.desk;
    const { events, hashes } = await resume(journal, journal.effects.length);
    expect(events.at(-1)).toMatchObject({ type: "turn.failed" });
    expect(JSON.stringify(events.at(-1)?.payload)).toContain("HTTP tools are no longer supported");
    // No linked session started and no stage ran: every effect replayed from its row.
    expect(events.filter((e) => e.type === "flow.stage_session_opened" || e.type.startsWith("node."))).toEqual([]);
    expect(hashes).toEqual(Object.fromEntries(journal.effects.map((e) => [e.effectId, e.requestHash])));
  });

  it("goes on from where it stopped, journaling the rest under the ids and hashes the harness would have", async () => {
    const journal = journals.routed;
    // The triager and the Loop's first attempt and verdict settled before the upgrade.
    const { events, hashes } = await resume(journal, 3);
    expect(events.at(-1), JSON.stringify(events.at(-1))).toMatchObject({
      type: "turn.completed",
      payload: { output: journal.output },
    });
    // Only what had not started runs now: the second attempt, its verdict and the reviews.
    const started = events.filter((e) => e.type === "flow.stage_session_opened").map((e) => [e.payload.path, e.payload.iterations]);
    expect(started.slice(0, 2)).toEqual([
      ["fixer", "2"],
      ["judge", "2"],
    ]);
    // The reviews run together: their sessions start in any order.
    expect(started.slice(2).sort()).toEqual([
      ["sec", "-"],
      ["sty", "-"],
    ]);
    expect(events.filter((e) => e.type === "flow.loop_verified").map((e) => e.payload)).toEqual([
      { path: "@1.bug", n: 2, pass: true },
    ]);
    expect(hashes).toEqual(Object.fromEntries(journal.effects.map((e) => [e.effectId, e.requestHash])));
  });
});
