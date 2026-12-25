/**
 * A session's own model (Host feature `session-model`): one of a connected provider's models,
 * which the session's turns use in place of the Tenant's. It is kept on the session
 * (`Session.model`): the Model Gate reads it at each call (`HostModelVault.readHostModel`) and a
 * turn's start describes it (`turn.start.model`). The Tenant's model, and every other session's,
 * stay as they are. While its provider is disconnected the session uses the Tenant's model again.
 *
 * What its turns call, and why, is kept too (`Session.modelRecord`, `SessionModelRecord`): set when
 * the session opens (the manifest's model, or the Tenant's and why), when it chooses or clears its
 * model, and again at each segment's start, when a provider was connected or disconnected or the
 * Tenant's model changed. Each change writes `session.model_changed`. A session opened with a role
 * (Host feature `model-roles`) starts with the role's model (`harness.roles`) in place of the
 * manifest's, through the same checks.
 */
import {
  agentModelChoice,
  type SessionModelChoice,
  type SessionModelRecord,
  type SessionModelView,
  type SubagentModel,
} from "@nylorun/core/contracts";
import { delegatesOf, type AgentManifest } from "@nylorun/core/define";
import type { Tx } from "../store/types.js";
import { canonical } from "../shared/canonical.js";
import { catalogModel, hostModelCatalog } from "../model/catalog.js";
import { activeHostCredentialRow, hostCredentialRowFor, modelBinding } from "../vault/service.js";
import { takesMessages } from "./commands.js";
import { lockedSession, sessionOf, type Session, type SessionAccess, type TenantContext } from "./context.js";
import { fail } from "./http.js";

/** The model the session's next turn uses, and where it comes from. */
export async function readSessionModel(
  ctx: TenantContext,
  id: string,
  access: SessionAccess | undefined,
): Promise<SessionModelView> {
  const session = await ctx.store.tx((t) => sessionOf(t, id, access));
  return ctx.vault.getSessionModel(session.model);
}

/**
 * Chooses the session's own model, or clears it (`choice` undefined) so its turns use the
 * Tenant's. A turn calls one model: the choice changes only while no turn runs or waits.
 */
export async function chooseSessionModel(
  ctx: TenantContext,
  id: string,
  choice: SessionModelChoice | undefined,
  access: SessionAccess | undefined,
): Promise<SessionModelView> {
  const session = await ctx.store.tx(async (t) => {
    const s = await lockedSession(t, id, access);
    if (!takesMessages(s))
      fail(409, "The session's turn is running or waits: choose its model when the turn ends", {
        code: "session_busy",
      });
    if (choice) await checkChoice(t, choice);
    const { model: _model, modelSource: _source, ...rest } = s;
    const next: Session = choice ? { ...rest, model: { provider: choice.provider, model: choice.model } } : rest;
    await noteSessionModel(t, next, await sessionModelRecordOf(t, next));
    await t.put("sessions", id, next);
    return next;
  });
  return ctx.vault.getSessionModel(session.model);
}

/** Why a session's turns call the Tenant's model in place of the one asked for, and that one. */
export interface ModelFallback {
  readonly reason: NonNullable<SessionModelRecord["reason"]>;
  readonly requested: NonNullable<SessionModelRecord["requested"]>;
}

/**
 * The model a new session starts with (Host feature `agent-model`): the one its version's
 * `harness.model` names, as `chooseSessionModel` would take it (`choice`), or, when it names one
 * the Tenant cannot use now (a provider not connected, a model its catalog does not list), why
 * (`fallback`), so the Tenant's model applies. Undefined when it names none. Never fails the
 * session.
 *
 * With `role` (Host feature `model-roles`): the model `harness.roles` names for it, through the
 * same checks, its fallback `by: "role"`. A role the version does not declare is
 * `400 unknown_role`.
 */
export async function agentModelOf(
  t: Tx,
  harness: { readonly model?: unknown; readonly roles?: unknown },
  role?: string,
): Promise<{ choice: SessionModelChoice } | { fallback: ModelFallback } | undefined> {
  const roles = (harness.roles ?? {}) as Record<string, unknown>;
  if (role !== undefined && (typeof roles !== "object" || typeof roles[role] !== "string"))
    fail(400, `The Agent's version declares no role ${role}${Object.keys(roles).length === 0 ? "" : `: it declares ${Object.keys(roles).sort().join(", ")}`}.`, {
      code: "unknown_role",
      details: { role, roles: Object.keys(roles).sort() },
    });
  const named = role === undefined ? harness.model : roles[role];
  if (typeof named !== "string") return undefined;
  const choice = agentModelChoice(named);
  if (!choice) return undefined;
  const issue = await choiceIssue(t, choice);
  return issue === undefined
    ? { choice }
    : { fallback: { reason: issue.reason, requested: { ...choice, by: role === undefined ? "manifest" : "role" } } };
}

/**
 * The model session `s`'s turns call now, and why (`SessionModelRecord`, as the Model Gate picks
 * it: `hostCredentialRowOf`): its own model while its provider is connected (`source` `manifest`
 * when its Agent's version named it, `role` when it is its role's, else `session`), else the
 * Tenant's, with the reason when it falls back. `fallback` is why the session opened without the
 * model its manifest or role names; kept from the session's record otherwise, until it chooses or
 * clears a model. A record of the role's model, or of its fallback, names the role. Undefined
 * while the Tenant has no model to fall back to.
 */
export async function sessionModelRecordOf(
  t: Tx,
  s: Pick<Session, "model" | "modelSource" | "modelRecord" | "role">,
  fallback?: ModelFallback,
): Promise<SessionModelRecord | undefined> {
  const role = s.role === undefined ? {} : { role: s.role };
  if (s.model) {
    const by = s.modelSource ?? "session";
    if (await hostCredentialRowFor(t, s.model.provider))
      return { provider: s.model.provider, model: s.model.model, source: by, ...(by === "role" ? role : {}) };
    return tenantModelRecord(t, { reason: "provider_not_connected", requested: { ...s.model, by } }, by === "role" ? role : {});
  }
  const kept =
    fallback ??
    (s.modelRecord?.reason !== undefined && (s.modelRecord.requested?.by === "manifest" || s.modelRecord.requested?.by === "role")
      ? { reason: s.modelRecord.reason, requested: s.modelRecord.requested }
      : undefined);
  return tenantModelRecord(t, kept, kept?.requested.by === "role" ? role : {});
}

async function tenantModelRecord(
  t: Tx,
  fallback: ModelFallback | undefined,
  role: { role?: string } = {},
): Promise<SessionModelRecord | undefined> {
  const row = await activeHostCredentialRow(t);
  if (!row) return undefined;
  const binding = modelBinding(row);
  return {
    provider: binding.provider,
    model: binding.model,
    source: "tenant",
    ...(fallback === undefined ? {} : { ...role, reason: fallback.reason, requested: { ...fallback.requested } }),
  };
}

/**
 * Keeps `record` as session `s`'s model record (the caller saves `s`) and, when it differs from
 * the one it had, writes `session.model_changed` with the one before. Returns whether it changed.
 */
export async function noteSessionModel(t: Tx, s: Session, record: SessionModelRecord | undefined): Promise<boolean> {
  if (canonical(record ?? null) === canonical(s.modelRecord ?? null)) return false;
  const previous = s.modelRecord;
  if (record === undefined) {
    delete s.modelRecord;
    return true;
  }
  s.modelRecord = record;
  await t.event(s.id, s.activeTurnId, "session.model_changed", { ...record, ...(previous ? { previous } : {}) });
  return true;
}

/** A choice names a connected provider and, when its catalog lists models, one of them. */
async function checkChoice(t: Tx, choice: SessionModelChoice): Promise<void> {
  const issue = await choiceIssue(t, choice);
  if (issue) fail(issue.status, issue.message, { code: issue.code });
}

/** Why `choice` is not one the Tenant can use now; undefined when it is. */
async function choiceIssue(
  t: Tx,
  choice: SessionModelChoice,
): Promise<{ status: 400 | 422; message: string; code: string; reason: ModelFallback["reason"] } | undefined> {
  if (!/^[a-zA-Z0-9._-]+$/.test(choice.provider))
    return { status: 400, message: "Invalid provider id", code: "invalid_request", reason: "invalid_model" };
  const row = await hostCredentialRowFor(t, choice.provider);
  if (!row)
    return {
      status: 422,
      message: `Model provider ${choice.provider} is not connected: connect it in Model Settings first`,
      code: "request_rejected",
      reason: "provider_not_connected",
    };
  // A custom endpoint serves the models it names; the provider's own model is always one.
  if (choice.provider === "custom" || modelBinding(row).model === choice.model) return undefined;
  const listed = hostModelCatalog().providers.find((provider) => provider.id === choice.provider);
  if (listed && listed.models.length > 0 && !catalogModel(choice.provider, choice.model))
    return {
      status: 422,
      message: `Unknown model ${choice.model} for provider ${choice.provider}`,
      code: "request_rejected",
      reason: "not_in_catalog",
    };
  return undefined;
}

/**
 * The subagents of `manifest` that name their own model (Host feature `subagent-model`), by the
 * path a subagent's calls carry (`<agent id>/<subagent id>`), each with the model it names.
 */
export function subagentModelsOf(manifest: AgentManifest): ReadonlyMap<string, string> {
  const named = new Map<string, string>();
  for (const { manifest: child } of delegatesOf(manifest))
    if (typeof child.model === "string") named.set(`${manifest.id}/${child.id}`, child.model);
  return named;
}

/**
 * The models session `s`'s subagents run on, by path: each one's own (`choice`) while the Tenant
 * can use it, else why not (`fallback`), so it runs on the agent's model. The session's own model
 * or role changes only the agent's model: a subagent that names its own keeps it.
 */
export async function subagentModelChoicesOf(
  t: Tx,
  manifest: AgentManifest,
): Promise<ReadonlyMap<string, { choice: SessionModelChoice } | { fallback: ModelFallback["reason"]; requested: SessionModelChoice }>> {
  const resolved = new Map<string, { choice: SessionModelChoice } | { fallback: ModelFallback["reason"]; requested: SessionModelChoice }>();
  for (const [path, named] of subagentModelsOf(manifest)) {
    const choice = agentModelChoice(named);
    if (!choice) continue;
    const issue = await choiceIssue(t, choice);
    resolved.set(path, issue === undefined ? { choice } : { fallback: issue.reason, requested: choice });
  }
  return resolved;
}

/**
 * The model the subagent at `path` runs on, for its `subagent.started`: its own, or the agent's
 * (`s.modelRecord`) with why its own is not used. Undefined for a subagent that names none.
 */
export async function subagentModelRecordOf(
  t: Tx,
  s: Pick<Session, "manifest" | "modelRecord">,
  path: string,
): Promise<SubagentModel | undefined> {
  const named = subagentModelsOf(s.manifest as AgentManifest).get(path);
  if (named === undefined) return undefined;
  const choice = agentModelChoice(named);
  const issue = choice ? await choiceIssue(t, choice) : undefined;
  if (choice && issue === undefined) return { provider: choice.provider, model: choice.model, source: "subagent" };
  const requested = choice ?? { provider: named.split("/")[0] ?? "", model: named.slice(named.indexOf("/") + 1) };
  return {
    provider: s.modelRecord?.provider ?? "",
    model: s.modelRecord?.model ?? "",
    source: "inherit",
    reason: issue?.reason ?? "invalid_model",
    requested: { ...requested, by: "subagent" },
  };
}
