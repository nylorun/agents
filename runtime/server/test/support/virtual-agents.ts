/**
 * Agents saved before kind `virtual` was removed, for the tests of what the Runtime does with
 * them now: saves refuse the kind, so a test makes an Agent of kind `none` and rewrites its row
 * and its manifest version as an older Runtime stored them.
 */
import { testTenantPool } from "./store.js";
import { patchStoredSession } from "./tenant.js";

/** The sandbox spec a session on a virtual Agent pinned when it opened. */
const VIRTUAL_SESSION_SANDBOX = { network: { preset: "none" }, idle: "15m" };

/**
 * Agent `id` and version `version` of manifest `manifest` become kind `virtual`, as stored before,
 * and so do its sessions `sessions` (of the Tenant under Host root `root`): they pinned a sandbox.
 */
export async function asVirtual(
  tenantId: string,
  id: string,
  manifest: string,
  options: { version?: number; root?: string; sessions?: readonly string[] } = {},
): Promise<void> {
  const version = options.version ?? 1;
  const sql = testTenantPool(tenantId);
  const [row] = await sql<{ body: { runtime?: Record<string, unknown> } }[]>`
    select body from nylorun.agent_manifests where name = ${manifest} and version = ${version}`;
  if (!row) throw new Error(`Agent manifest ${manifest}@${version} not found`);
  const body = { ...row.body, runtime: { ...(row.body.runtime ?? {}), kind: "virtual" } };
  await sql`update nylorun.agent_manifests set body = ${JSON.stringify(body)}::text::json
    where name = ${manifest} and version = ${version}`;
  await sql`update nylorun.workspaces set kind = 'virtual' where id = ${id}`;
  for (const session of options.sessions ?? [])
    await patchStoredSession(options.root!, tenantId, session, { sandbox: VIRTUAL_SESSION_SANDBOX });
}

/** Agent `to` takes over Agent `from`'s disk versions, as if it had made them. */
export async function moveDiskVersions(tenantId: string, from: string, to: string): Promise<void> {
  await testTenantPool(tenantId)`update nylorun.artifacts set environment_id = ${to} where environment_id = ${from}`;
}
