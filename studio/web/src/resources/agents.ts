import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentManifestView } from "@nylorun/agents";
import { createTenantClient } from "@/proxy-client";
import { messageOf } from "@/resources/reads";

/**
 * The Tenant's agents (protocol 21): each agent's latest version, read whole as the session list
 * is, so the sidebar, the agents table and the new-session picker count them the same way.
 */
export type AgentCatalog = {
  status: "Loading" | "Ready" | "Failed";
  /** A read is in flight; what was read before stays until it answers. */
  pending: boolean;
  /** Each agent's latest version. */
  manifests: readonly AgentManifestView[];
  /** Why the agents could not be read. */
  error: string;
  /** The same as `error`: the pickers say it beside the agents they could not list. */
  manifestsError: string;
  reload: () => void;
};

/** Reads the catalog once, and again on each `reload`; a newer read wins over an older one. */
export function useAgentCatalog(tenantId: string): AgentCatalog {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const [state, setState] = useState<Omit<AgentCatalog, "reload">>({
    status: "Loading",
    pending: true,
    manifests: [],
    error: "",
    manifestsError: "",
  });
  const latest = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
    latest.current?.abort();
    const current = new AbortController();
    latest.current = current;
    setState((previous) => ({ ...previous, pending: true }));
    sdk.agents.list({ signal: current.signal }).then(
      (manifests) => {
        if (current.signal.aborted) return;
        setState({
          status: "Ready",
          pending: false,
          manifests: Array.isArray(manifests) ? manifests : [],
          error: "",
          manifestsError: "",
        });
      },
      (cause: unknown) => {
        if (current.signal.aborted) return;
        const message = messageOf(cause);
        setState((previous) => ({ ...previous, status: "Failed", pending: false, error: message, manifestsError: message }));
      },
    );
  }, [sdk]);
  useEffect(() => {
    reload();
    return () => latest.current?.abort();
  }, [reload]);
  return useMemo(() => ({ ...state, reload }), [state, reload]);
}
