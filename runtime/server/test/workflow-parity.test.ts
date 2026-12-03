import { expect, it, describe } from "vitest";
import { z } from "zod";
import {
  Agent,
  createClient,
  type AgentsClient,
  type BuiltAgent,
  type BuiltWorkflow,
} from "@nylorun/agents";
import { startTestTenant } from "./support/tenant.js";
import { startToolServer, type ToolServer } from "./support/tool-server.js";
import { setToolPolicy } from "./support/tool-policy.js";
import { withFlowCaller } from "./support/flows.js";

/**
 * Client-only parity suite.
 * The same cases run against one agent and one agent that calls a flow (a subagent whose body is
 * the flow, which the Runtime runs in a linked workflow session), through the SDK only. The
 * worker's tool is a remote MCP server's, a test service: the Runtime runs no code of the developer's.
 * A flow's waits are its linked session's: `pending` on the flow's session lists the worker's.
 */

const APP = "workflow-parity-app-token-aaaaaa";

type Kind = "agent" | "workflow";

type Gates = {
  /** When true, the model calls the tool the Tenant's tool policy holds for a human. */
  requireApproval: boolean;
  /** When true, the tool's service holds its answer until released (cancel / kill / redeploy). */
  holdRun: boolean;
};

function createGates(): Gates & {
  releaseRun: () => void;
  waitUntilHeld: () => Promise<void>;
} {
  const gates: Gates = { requireApproval: false, holdRun: false };
  let release!: () => void;
  let heldResolve!: () => void;
  let holdPromise = new Promise<void>((r) => {
    release = r;
  });
  let heldPromise = new Promise<void>((r) => {
    heldResolve = r;
  });
  let held = false;

  return {
    get requireApproval() {
      return gates.requireApproval;
    },
    set requireApproval(v: boolean) {
      gates.requireApproval = v;
    },
    get holdRun() {
      return gates.holdRun;
    },
    set holdRun(v: boolean) {
      gates.holdRun = v;
    },
    releaseRun: () => release(),
    waitUntilHeld: async () => {
      for (let i = 0; i < 400 && !held; i++)
        await new Promise((r) => setTimeout(r, 10));
      if (!held) throw new Error("the work call was not held");
      await heldPromise;
    },
    /** Internal: reset hold latch for a fresh mid-run. */
    _armHold() {
      held = false;
      holdPromise = new Promise<void>((r) => {
        release = r;
      });
      heldPromise = new Promise<void>((r) => {
        heldResolve = r;
      });
    },
    async _runHold() {
      if (!gates.holdRun) return;
      held = true;
      heldResolve();
      await holdPromise;
    },
  } as Gates & {
    releaseRun: () => void;
    waitUntilHeld: () => Promise<void>;
    _armHold: () => void;
    _runHold: () => Promise<void>;
  };
}

/** The worker's tool service: `work` answers at once, or holds while `gates.holdRun`. */
async function startWorkService(gates: ReturnType<typeof createGates>) {
  const work = async ({ note }: { note: string }) => {
    await (gates as unknown as { _runHold: () => Promise<void> })._runHold();
    return { done: true as const, note };
  };
  return startToolServer({ work, approved_work: work });
}

/**
 * The MCP server with `work`, and `approved_work`: the same call, which the Tenant's tool policy
 * asks a person about.
 */
function workTools(service: ToolServer) {
  const input = z.object({ note: z.string() });
  const output = z.object({ done: z.literal(true), note: z.string() });
  return service.mcp({
    work: { description: "Do the parity work.", input, output },
    approved_work: {
      description: "Do the parity work, once a human approves.",
      input,
      output,
    },
  });
}

function buildWorker(service: ToolServer, id: string) {
  return Agent({
    id,
    name: id,
    instructions: "Always call the work tool with the user note, then stop.",
  })
    .mcp(workTools(service))
    .build();
}

function buildDefinition(
  kind: Kind,
  service: ToolServer
): BuiltAgent | BuiltWorkflow {
  if (kind === "agent") return buildWorker(service, "parity");
  return Agent({ id: "parity" })
    .instructions("Call parity-flow with the user's note, then stop.")
    .subagents(Agent({ id: "parity-flow", description: "Runs the parity worker." }).pipe(buildWorker(service, "parity-worker")))
    .build();
}

/** Redeploy variant: same id, different hashed document (new manifest hash). */
function buildRedeployed(
  kind: Kind,
  service: ToolServer
): BuiltAgent | BuiltWorkflow {
  if (kind === "agent") {
    return Agent({
      id: "parity",
      name: "parity",
      instructions: "REDEPLOYED — still call work, then stop.",
    })
      .mcp(workTools(service))
      .build();
  }
  // The flow embeds its worker, so the worker's new instructions change the caller's hash.
  return Agent({ id: "parity" })
    .instructions("Call parity-flow with the user's note, then stop.")
    .subagents(
      Agent({ id: "parity-flow", description: "Runs the parity worker." }).pipe(
        Agent({
          id: "parity-worker",
          name: "parity-worker",
          instructions: "REDEPLOYED worker — call work, then stop.",
        })
          .mcp(workTools(service))
          .build()
      )
    )
    .build();
}

/**
 * Calls `work`, or `approved_work` while `gates.requireApproval`, then answers "done". For a flow,
 * the root agent calls `parity-flow` with the user's note, and the flow's worker calls `work`.
 */
function modelFor(kind: Kind, gates: Gates) {
  const worker = scriptedModel(gates) as Parameters<typeof withFlowCaller>[0];
  return kind === "agent" ? worker : withFlowCaller(worker, "parity-flow", "parity");
}

function scriptedModel(gates: Gates) {
  let calls = 0;
  return async (effect: {
    input?: { prompt?: { kind?: string }[] };
  }) => {
    calls += 1;
    const prompt = effect.input?.prompt ?? [];
    const last = prompt.at(-1);
    if (last?.kind === "tool-result") {
      return { output: [{ type: "text" as const, text: "done" }] };
    }
    return {
      output: [
        {
          type: "tool-call" as const,
          id: `call-${calls}`,
          name: gates.requireApproval ? "tools__approved_work" : "tools__work",
          args: { note: "parity-note" },
        },
      ],
    };
  };
}

async function collectUntil(
  session: ReturnType<AgentsClient["session"]>,
  options: {
    cursor?: string;
    follow?: boolean;
    /** When set, only these session ids count for turn terminal events. */
    rootSessionId?: string;
    done: (events: {
      type: string;
      cursor: string;
      sessionId: string;
      payload: unknown;
    }[]) => boolean;
    timeoutMs?: number;
  }
) {
  const events: {
    type: string;
    cursor: string;
    sessionId: string;
    payload: unknown;
  }[] = [];
  const timeoutMs = options.timeoutMs ?? 20_000;
  const deadline = Date.now() + timeoutMs;
  for await (const event of session.observe({
    cursor: options.cursor,
    follow: options.follow,
  })) {
    events.push({
      type: event.type,
      cursor: event.cursor,
      sessionId: event.sessionId,
      payload: event.payload,
    });
    if (options.done(events)) break;
    if (Date.now() > deadline) throw new Error("observe timeout");
  }
  return events;
}

function rootTurnDone(
  rootSessionId: string
): (events: { type: string; sessionId: string }[]) => boolean {
  return (ev) =>
    ev.some(
      (e) =>
        e.sessionId === rootSessionId &&
        (e.type === "turn.completed" || e.type === "turn.failed")
    );
}

async function waitStatus(
  session: ReturnType<AgentsClient["session"]>,
  statuses: string[],
  timeoutMs = 15_000
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const view = await session.inspect();
    if (statuses.includes(view.status)) return view;
    await new Promise((r) => setTimeout(r, 25));
  }
  const last = await session.inspect();
  throw new Error(
    `timeout waiting for status ${statuses.join("|")}; got ${last.status}`
  );
}

/** Wait until inspect/pending exposes at least one human wait (paused or waiting+waits). */
async function waitForWaits(
  session: ReturnType<AgentsClient["session"]>,
  timeoutMs = 15_000
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const waits = await session.pending();
    if (Array.isArray(waits) && waits.length > 0) {
      return { view: await session.inspect(), waits };
    }
    const view = await session.inspect();
    if (["idle", "completed", "failed", "cancelled"].includes(view.status)) {
      throw new Error(
        `expected waits but session settled as ${view.status}`
      );
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timeout waiting for pending interaction");
}

function interactionIdOf(wait: unknown): string {
  const w = wait as {
    interactionId?: string;
    interaction?: { id?: string };
  };
  const id = w.interactionId ?? w.interaction?.id;
  if (!id) throw new Error(`no interaction id in wait: ${JSON.stringify(wait)}`);
  return id;
}

/**
 * The session whose `pending` lists a turn's waits: the root's, or, when it calls a flow, the
 * flow's linked session, which the root's `node.agent` names.
 */
async function waitsSessionOf(
  client: AgentsClient,
  root: ReturnType<AgentsClient["session"]>,
  kind: Kind
): Promise<ReturnType<AgentsClient["session"]>> {
  if (kind === "agent") return root;
  for await (const event of root.observe()) {
    if (event.sessionId === root.id && event.type === "node.agent")
      return client.session((event.payload as { sessionId: string }).sessionId);
  }
  throw new Error(`${root.id} called no flow`);
}

function ownerSessionOf(
  root: ReturnType<AgentsClient["session"]>,
  wait: unknown
): string {
  const w = wait as { sessionId?: string };
  return w.sessionId ?? root.id;
}

describe.each([["agent"], ["workflow"]] as const)(
  "parity suite (%s)",
  (kind) => {
    it(
      "register, input, observe/cursor, inspect/history, approve, cancel, kill/restart, redeploy pin, idempotency",
      async () => {
        // --- register ---
        const gates = createGates();
        gates._armHold();
        const first = await startTestTenant({
          applicationKey: APP,
          retainRoot: true,
          modelProvider: modelFor(kind, gates),
        });
        const service = await startWorkService(gates);
        const client = createClient({
          url: first.url,
          key: first.applicationKey,
          tenant: first.tenantId,
        });
        await client.agentManifests.save({ agent: buildDefinition(kind, service) });
        await client.agents.put("parity", { manifest: "parity" });
        await setToolPolicy(first, [{ effect: "ask", tool: "approved_work" }]);

        const listed = await client.agentManifests.list();
        const registered = listed.find((manifest) => manifest.name === "parity");
        expect(registered).toMatchObject({ version: 1 });
        // A flow is an agent's tool: a subagent whose body is the flow. No Agent runs one itself.
        const harness = registered!.manifest.harness as { kind?: string; tools?: { agent?: { kind?: string } }[] };
        expect(harness.kind).not.toBe("workflow");
        if (kind === "workflow") expect(harness.tools?.[0]?.agent?.kind).toBe("workflow");

        // --- create session + input (happy path completes) ---
        const sessionA = await client.createSession({
          id: `parity-${kind}-a`,
          agent: "parity",
          ownerUserId: "user-1",
        });
        const completedA = collectUntil(sessionA, {
          done: rootTurnDone(sessionA.id),
        });
        await sessionA.input("run parity", { idempotencyKey: "msg-a" });
        const eventsA = await completedA;
        expect(
          eventsA.some(
            (e) => e.sessionId === sessionA.id && e.type === "turn.completed"
          )
        ).toBe(true);
        expect(
          eventsA.some(
            (e) => e.sessionId === sessionA.id && e.type === "turn.failed"
          )
        ).toBe(false);

        // --- observe + resume from cursor ---
        const sessionB = await client.createSession({
          id: `parity-${kind}-b`,
          agent: "parity",
          ownerUserId: "user-1",
        });
        const firstBatch: { type: string; cursor: string }[] = [];
        let midCursor = "";
        const observeFirst = (async () => {
          for await (const event of sessionB.observe()) {
            firstBatch.push({ type: event.type, cursor: event.cursor });
            if (firstBatch.length === 1) {
              midCursor = event.cursor;
              break;
            }
          }
        })();
        await sessionB.input("cursor run", { idempotencyKey: "msg-b" });
        await observeFirst;
        expect(midCursor).toBeTruthy();

        const resumed = await collectUntil(sessionB, {
          cursor: midCursor,
          done: rootTurnDone(sessionB.id),
        });
        expect(resumed[0]?.cursor).not.toBe(midCursor);
        expect(
          resumed.some(
            (e) => e.sessionId === sessionB.id && e.type === "turn.completed"
          )
        ).toBe(true);

        // --- inspect + history ---
        // Turn completion settles the session to idle/completed (both are terminal).
        const viewB = await waitStatus(sessionB, ["idle", "completed"]);
        expect(viewB).toMatchObject({
          id: `parity-${kind}-b`,
          agentId: "parity",
          ownerUserId: "user-1",
        });
        expect(["idle", "completed"]).toContain(viewB.status);
        expect(typeof viewB.manifestHash).toBe("string");
        expect((viewB.manifestHash as string).length).toBeGreaterThan(0);

        const historyB = await sessionB.history();
        expect(historyB.items.length).toBeGreaterThan(0);
        expect(
          historyB.items.some((e) => e.type === "turn.completed")
        ).toBe(true);

        // --- approve an interaction ---
        // Answer on the session that owns the wait: root for agents,
        // linked agent session when a workflow surfaces aggregated waits.
        gates.requireApproval = true;
        const sessionC = await client.createSession({
          id: `parity-${kind}-c`,
          agent: "parity",
          ownerUserId: "user-1",
        });
        await sessionC.input("needs approval", { idempotencyKey: "msg-c" });
        const waitingC = await waitsSessionOf(client, sessionC, kind);
        const { waits: waitsC } = await waitForWaits(waitingC);
        const waitC = waitsC[0]!;
        const interactionId = interactionIdOf(waitC);
        const ownerId = ownerSessionOf(waitingC, waitC);
        await client.session(ownerId).approve(interactionId, true, {
          idempotencyKey: "approve-c",
        });
        await waitStatus(sessionC, ["idle", "completed"]);
        const histC = await sessionC.history();
        expect(histC.items.some((e) => e.type === "turn.completed")).toBe(true);

        // --- cancel mid-run ---
        gates.requireApproval = false;
        gates.holdRun = true;
        gates._armHold();
        const sessionD = await client.createSession({
          id: `parity-${kind}-d`,
          agent: "parity",
          ownerUserId: "user-1",
        });
        await sessionD.input("cancel me", { idempotencyKey: "msg-d" });
        await gates.waitUntilHeld();
        await sessionD.cancel({ idempotencyKey: "cancel-d" });
        gates.holdRun = false;
        gates.releaseRun();
        const cancelled = await waitStatus(sessionD, ["cancelled"]);
        expect(cancelled.status).toBe("cancelled");

        // --- kill Runtime mid-run and restart ---
        // Pause for approval (durable), kill Runtime, restart, then approve.
        gates.requireApproval = true;
        gates.holdRun = false;
        const sessionE = await client.createSession({
          id: `parity-${kind}-e`,
          agent: "parity",
          ownerUserId: "user-1",
        });
        await sessionE.input("survive restart", { idempotencyKey: "msg-e" });
        const waitingE = await waitsSessionOf(client, sessionE, kind);
        const { waits: waitsE } = await waitForWaits(waitingE);
        const waitE = waitsE[0]!;
        const interactionE = interactionIdOf(waitE);
        const ownerE = ownerSessionOf(waitingE, waitE);
        const pinnedHashBefore = (await sessionE.inspect())
          .manifestHash as string;

        const root = first.root;
        const tenantId = first.tenantId;
        const applicationKey = first.applicationKey;
        await first.close();

        const second = await startTestTenant({
          hostRoot: root,
          retainRoot: true,
          tenantId,
          applicationKey,
          modelProvider: modelFor(kind, gates),
        });
        const client2 = createClient({
          url: second.url,
          key: second.applicationKey,
          tenant: second.tenantId,
        });

        const sessionE2 = client2.session(`parity-${kind}-e`);
        // Waits survive restart; approve on the owning session.
        const afterRestart = await waitForWaits(await waitsSessionOf(client2, sessionE2, kind), 25_000);
        expect(afterRestart.waits.length).toBeGreaterThan(0);
        await client2.session(ownerE).approve(interactionE, true, {
          idempotencyKey: "approve-e",
        });
        await waitStatus(sessionE2, ["idle", "completed"], 25_000);
        const histE = await sessionE2.history();
        expect(histE.items.some((e) => e.type === "turn.completed")).toBe(true);
        expect((await sessionE2.inspect()).manifestHash).toBe(pinnedHashBefore);

        // --- redeploy mid-run (pinning) ---
        const sessionF = await client2.createSession({
          id: `parity-${kind}-f`,
          agent: "parity",
          ownerUserId: "user-1",
        });
        const pinF = (await sessionF.inspect()).manifestHash as string;
        await sessionF.input("pin me", { idempotencyKey: "msg-f" });
        const waitingF = await waitsSessionOf(client2, sessionF, kind);
        const { waits: waitsF } = await waitForWaits(waitingF);
        const waitF = waitsF[0]!;
        const interactionF = interactionIdOf(waitF);
        const ownerF = ownerSessionOf(waitingF, waitF);

        // The live session's pin must remain pinF.
        await client2.agentManifests.save({ agent: buildRedeployed(kind, service) });

        const listedAfter = await client2.agentManifests.list();
        const defAfter = listedAfter.find((manifest) => manifest.name === "parity");
        expect(defAfter).toMatchObject({ version: 2 });
        expect(defAfter!.hash).not.toBe(registered!.hash);

        const midView = await sessionF.inspect();
        expect(midView.manifestHash).toBe(pinF);

        await client2.session(ownerF).approve(interactionF, true, {
          idempotencyKey: "approve-f",
        });
        await waitStatus(sessionF, ["idle", "completed"], 25_000);
        const afterView = await sessionF.inspect();
        expect(afterView.manifestHash).toBe(pinF);

        // The Agent tracks its manifest, so the save moved it: the paused turn kept
        // its pin to the end, and a new session on it pins version 2. An Agent pinned to version
        // 2 runs the redeployed definition too.
        gates.requireApproval = false;
        const sessionOld = await client2.createSession({
          id: `parity-${kind}-f1`,
          agent: "parity",
          ownerUserId: "user-1",
        });
        const viewOld = await sessionOld.inspect();
        expect(viewOld).toMatchObject({ manifest: { name: "parity", version: 2 } });
        expect(viewOld.manifestHash).not.toBe(pinF);
        await client2.agents.put("parity-2", { manifest: "parity@2" });
        const sessionF2 = await client2.createSession({
          id: `parity-${kind}-f2`,
          agent: "parity-2",
          ownerUserId: "user-1",
        });
        const viewF2 = await sessionF2.inspect();
        expect(viewF2).toMatchObject({ agentId: "parity-2", manifest: { name: "parity", version: 2 } });
        expect(viewF2.manifestHash).not.toBe(pinF);
        const doneF2 = collectUntil(sessionF2, {
          done: rootTurnDone(sessionF2.id),
        });
        await sessionF2.input("new pin", { idempotencyKey: "msg-f2" });
        await doneF2;

        // --- same input twice with same idempotency key ---
        const sessionG = await client2.createSession({
          id: `parity-${kind}-g`,
          agent: "parity",
          ownerUserId: "user-1",
        });
        const r1 = await sessionG.input("once", { idempotencyKey: "msg-g" });
        const r2 = await sessionG.input("once", { idempotencyKey: "msg-g" });
        expect(r2).toEqual(r1);
        await waitStatus(sessionG, ["idle", "completed"]);
        const histG = await sessionG.history();
        const completedTurns = histG.items.filter(
          (e) => e.type === "turn.completed"
        );
        expect(completedTurns).toHaveLength(1);

        // Conflicting body with same key must 409.
        await expect(
          sessionG.input("different", { idempotencyKey: "msg-g" })
        ).rejects.toThrow();

        // Every call reached the service; none ran in the Runtime.
        expect(service.calls.length).toBeGreaterThan(0);
        await service.close();
        await second.close();
      },
      120_000
    );
  }
);
