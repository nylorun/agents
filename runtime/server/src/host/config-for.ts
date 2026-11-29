import { hostedTenantPaths, tenantPaths } from "../tenant/paths.js";
import type { Logger, TenantConfig } from "../tenant/types.js";

/**
 * Builds the TenantConfig of the Host's Tenant for `openTenantRuntime`.
 * The sandbox backend here is the Host default; a Tenant's seeded `sandbox.backend`
 * setting overrides it when the Tenant opens.
 */
export function configForFactory(options: {
  hostRoot: string;
  logger: Logger;
  mode?: TenantConfig["mode"];
  /** Override model; default vault. Fixture/scripted require ephemeral/test mode. */
  model?: TenantConfig["model"];
  /** How Tenants may call MCP servers and HTTP tools (`StackConfig.delivery`). */
  delivery?: TenantConfig["delivery"];
  /** The trusted issuers of the identity file (`NYLORUN_IDENTITY_FILE`). */
  issuers?: TenantConfig["issuers"];
  /** The URL clients reach the Runtime API at (`NYLORUN_PUBLIC_URL`). */
  publicUrl?: string;
  /** The A2A server's settings (`StackConfig.a2a`). */
  a2a?: TenantConfig["a2a"];
  /** The hosted Tenants the Host's own Tenant administers (`NYLORUN_TENANT_CREATION=on`). */
  tenants?: TenantConfig["tenants"];
  /** The hosted Tenants open now, which our harness connects to as well. */
  hostedTenantIds?: TenantConfig["hostedTenantIds"];
  /**
   * Configs for hosted Tenants: their own directory (`hostedTenantPaths`), no trusted issuers
   * (an issuer's token names no Tenant, so it is the Host's own Tenant's alone) and no hosted
   * Tenants to administer.
   */
  hosted?: boolean;
}): (id: string) => TenantConfig {
  return (id: string): TenantConfig => {
    const tenant = options.hosted ? hostedTenantPaths(options.hostRoot, id) : tenantPaths(options.hostRoot);
    const sandboxBackend: TenantConfig["sandbox"]["backend"] = "auto";
    return {
      tenantId: id,
      mode: options.mode ?? "shared",
      paths: tenant,
      sandbox: { backend: sandboxBackend },
      model: options.model ?? { kind: "vault" },
      ...(options.delivery ? { delivery: options.delivery } : {}),
      ...(options.issuers && !options.hosted ? { issuers: options.issuers } : {}),
      ...(options.tenants && !options.hosted ? { tenants: options.tenants } : {}),
      ...(options.hostedTenantIds && !options.hosted ? { hostedTenantIds: options.hostedTenantIds } : {}),
      ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
      ...(options.a2a ? { a2a: options.a2a } : {}),
      logger: {
        info: (message, fields) =>
          options.logger.info(message, { tenantId: id, ...fields }),
        warn: (message, fields) =>
          options.logger.warn(message, { tenantId: id, ...fields }),
        error: (message, fields) =>
          options.logger.error(message, { tenantId: id, ...fields }),
      },
    };
  };
}
