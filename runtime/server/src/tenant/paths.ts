import { isTenantId } from "@nylorun/core/compatibility";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { TenantPaths } from "./types.js";

export interface HostPaths {
  root: string;
  config: string; // host.json
  credentials: string; // host-credentials.json
  home: string;
  tmp: string;
  /** The Tenant directory (`tenantPaths`). */
  tenant: string;
}

function assertContained(parent: string, child: string): void {
  const root = parent.endsWith(sep) ? parent : parent + sep;
  if (child !== parent && !child.startsWith(root)) {
    throw new Error(`Path ${child} escapes the Host root ${parent}`);
  }
}

/** Host layout under NYLORUN_HOME / ~/.nylorun. */
export function hostPaths(hostRoot: string): HostPaths {
  const root = resolve(hostRoot);
  return {
    root,
    config: join(root, "host.json"),
    credentials: join(root, "host-credentials.json"),
    home: join(root, "home"),
    tmp: join(root, "tmp"),
    tenant: join(root, "tenant"),
  };
}

/**
 * Absolute paths of the Tenant directory, `<hostRoot>/tenant/`: a Host serves one Tenant
 *, so the directory has no id segment. Asserts that it stays inside the Host
 * root after realpath.
 *
 * The directory holds what stays on the Host (the Tenant's data is its database): `home/`,
 * `sandboxes/`, `blobs/` (the `fs` BlobStore, when the Host has no
 * Object store), `logs/tenant.log`. The vault key is the one exception:
 * it lives beside the Tenant directory, in `<hostRoot>/keys/vault-kek`, which the local stack
 * mounts only into the gateway, never into the runtime container.
 */
export function tenantPaths(hostRoot: string): TenantPaths {
  mkdirSync(hostRoot, { recursive: true });
  const host = realpathSync(hostRoot);
  const root = join(host, "tenant");
  if (existsSync(root)) assertContained(host, realpathSync(root));
  return {
    root,
    kek: join(host, "keys", "vault-kek"),
    home: join(root, "home"),
    sandboxes: join(root, "sandboxes"),
    blobs: join(root, "blobs"),
    logs: join(root, "logs"),
    log: join(root, "logs", "tenant.log"),
  };
}

/**
 * Absolute paths of hosted Tenant `tenantId`'s directory, `<hostRoot>/tenants/<id>/`: the same
 * layout as the Host's own Tenant's (`tenantPaths`), and the same vault key beside it.
 */
export function hostedTenantPaths(hostRoot: string, tenantId: string): TenantPaths {
  if (!isTenantId(tenantId)) throw new Error(`Invalid Tenant id: ${tenantId}`);
  mkdirSync(hostRoot, { recursive: true });
  const host = realpathSync(hostRoot);
  const root = join(host, "tenants", tenantId);
  if (existsSync(root)) assertContained(host, realpathSync(root));
  return {
    root,
    kek: join(host, "keys", "vault-kek"),
    home: join(root, "home"),
    sandboxes: join(root, "sandboxes"),
    blobs: join(root, "blobs"),
    logs: join(root, "logs"),
    log: join(root, "logs", "tenant.log"),
  };
}
