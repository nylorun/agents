/**
 * The session view every protocol 19 read builds on (`sessions-v19.ts`): its status, waits,
 * model and uncertain effects.
 */
import { aggregateWaits, isWorkflowManifest } from "../core/flow-host.js";
import type { Tx } from "../store/types.js";
import { harnessOf, type Session } from "./context.js";
import { sessionModelRecordOf } from "./session-model.js";

/** The session resource returned by `GET`/`PUT /v1/sessions/:id`. */
export async function sessionView(t: Tx, s: Session): Promise<unknown> {
  let waits: unknown = Array.isArray(s.waits)
    ? s.waits.map((call: any) => ({
        invocationId: call.invocationId,
        interaction: call.interaction,
        wait: call.wait,
        status: call.status,
      }))
    : s.waits;
  if (isWorkflowManifest(s.manifest)) {
    const aggregated = await aggregateWaits({ t, workflowSessionId: s.id });
    if (aggregated.length > 0) waits = aggregated;
  }
  const uncertain = await t.effectsForSession<any>(s.id, {
    statuses: ["uncertain"],
  });
  return {
    id: s.id,
    agentId: s.agentId,
    ownerUserId: s.ownerUserId,
    manifest: s.definition ?? null,
    manifestHash: s.manifestHash,
    status: s.status,
    activeTurnId: s.activeTurnId,
    queuedMessages: await t.countQueuedMessages(s.id),
    harness: harnessOf(s),
    ...(s.closedReason === undefined ? {} : { closedReason: s.closedReason }),
    mcpSnapshot: s.mcpSnapshot ?? null,
    mcpDiagnostics: s.mcpDiagnostics ?? [],
    // As its last turn started; a session that kept none yet (older, or opened before the
    // Tenant had a model) answers what its next turn would call.
    model: isWorkflowManifest(s.manifest) ? null : (s.modelRecord ?? (await sessionModelRecordOf(t, s)) ?? null),
    waits,
    error: s.error,
    uncertainEffects: uncertain.map((e) => ({
      effectId: e.request.effectId,
      turnId: e.request.turnId,
      kind: e.request.kind,
      error: e.error,
    })),
  };
}
