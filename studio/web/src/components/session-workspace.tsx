import { useCallback, useMemo } from "react";
import { Link } from "react-router-dom";
import { createTenantClient, createTenantManagementClient } from "@/proxy-client";
import { useRead } from "@/resources/reads";
import { sessionPath, workspacePath } from "@/agent-path";
import { keepText } from "@/workspace-list";
import { coverageCounts, type Coverage } from "@/credential-coverage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Metadata, ReadState } from "@/components/resource-layout";
import { CoverageList } from "@/components/coverage-list";
import { Section } from "@/components/workspace-header";
import { WorkspaceState, ManifestVersion, computeOf, date } from "@/components/workspaces";
import { EgressRow, egressOf } from "@/components/workspace-egress";
import type { ManifestVersion as PinnedVersion } from "@/manifest/model";

/**
 * A session's Agent tab, Workspace view: where the session runs. It shows its workspace (its
 * state, sandbox, whether it is kept), the agent version the session pinned when it opened beside
 * the one the sandbox was last pointed at, what its MCP servers get from the workspace's secrets,
 * its disk, the connections its sandbox opened while this session's turns ran, and the other
 * sessions in it. It only reads: what changes a workspace (a reset, a restore, a secret) changes
 * it for every session in it, so those are on the workspace's own page.
 */
export function SessionWorkspacePanel({
  tenantId,
  sessionId,
  workspace: agentId,
  version,
}: {
  tenantId: string;
  sessionId: string;
  /** The workspace it runs in. */
  workspace: string;
  /** The agent version the session pinned, when known. */
  version?: PinnedVersion;
}) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const management = useMemo(() => createTenantManagementClient(tenantId), [tenantId]);
  const loadAgent = useCallback((signal: AbortSignal) => sdk.workspaces.get(agentId, { signal }), [sdk, agentId]);
  const read = useRead(loadAgent);
  // A Runtime without credential coverage shows none.
  const loadCoverage = useCallback(
    async (): Promise<Coverage | undefined> =>
      version === undefined
        ? undefined
        : management.coverage({ agent: `${version.name}@${version.version}`, workspace: agentId }).then(
            (coverage) => (Array.isArray(coverage.entries) ? coverage : undefined),
            () => undefined,
          ),
    [management, agentId, version],
  );
  const coverage = useRead(loadCoverage).data;
  const counts = coverage ? coverageCounts(coverage) : undefined;
  const s = read.data;
  const others = s?.sessions.filter((session) => session.id !== sessionId) ?? [];
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          className="min-w-0 break-all font-mono text-sm font-medium underline underline-offset-4"
          to={workspacePath(agentId)}
        >
          {agentId}
        </Link>
        {s ? (
          <>
            <Badge variant="outline">{s.kind}</Badge>
            <WorkspaceState state={s.state} />
          </>
        ) : null}
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" disabled={read.pending} onClick={read.reload}>
            Refresh
          </Button>
          <Button size="sm" asChild>
            <Link to={workspacePath(agentId)}>Open workspace</Link>
          </Button>
        </div>
      </div>
      <ReadState {...read} onRetry={read.reload} />
      {read.error ? (
        <p className="text-sm text-muted-foreground">If the workspace was deleted, so was this session.</p>
      ) : null}
      {s ? (
        <>
          <Section title="What it runs">
            <Metadata
              entries={[
                ["Opened on", version ? `${version.name} v${version.version}` : "—"],
                ["Kept", keepText(s)],
                [
                  "Its sandbox runs",
                  <span>
                    <ManifestVersion agent={s} />
                    {version &&
                    s.sandboxAgent &&
                    (version.name !== s.sandboxAgent.name || version.version !== s.sandboxAgent.version)
                      ? " — not the version the session pinned"
                      : ""}
                  </span>,
                ],
                ["Harness", s.sandbox?.harness ?? "—"],
                [
                  "Sandbox",
                  s.kind === "none"
                    ? "None: credentials only"
                    : `Pod · ${computeOf(s)}${s.sandbox?.resources ? ` · ${s.sandbox.resources.cpus} CPU · ${s.sandbox.resources.memory}` : ""}`,
                ],
                [
                  "Allowed hosts",
                  s.kind === "none"
                    ? "—"
                    : s.sandbox?.network?.allowedHosts?.length
                      ? s.sandbox.network.allowedHosts.join(", ")
                      : "None",
                ],
              ]}
            />
          </Section>
          {coverage && coverage.entries.length > 0 ? (
            <Section
              title={`What its tools get${counts ? ` · ${counts.covered} of ${coverage.entries.length} covered` : ""}`}
              actions={
                <Link className="text-sm underline underline-offset-4" to={workspacePath(agentId, "vault")}>
                  Open the vault
                </Link>
              }
            >
              <CoverageList coverage={coverage} />
            </Section>
          ) : (
            <Section title="Secrets">
              <p className="text-sm text-muted-foreground">
                Its agent declares no MCP server that takes a credential.
              </p>
              <Link className="text-sm underline underline-offset-4" to={workspacePath(agentId, "vault")}>
                The workspace's vault
              </Link>
            </Section>
          )}
          {s.disk ? (
            <Section title="Disk">
              <Metadata
                entries={[
                  ["Latest version", s.disk.latestVersion === null ? "None kept" : `v${s.disk.latestVersion}`],
                  ...(s.disk.operation
                    ? ([
                        [
                          "In progress",
                          `${s.disk.operation.kind}${s.disk.operation.version ? ` v${s.disk.operation.version}` : ""} since ${date(s.disk.operation.startedAt)}`,
                        ],
                      ] as [string, string][])
                    : []),
                ]}
              />
              <Link className="text-sm underline underline-offset-4" to={workspacePath(agentId, "disk")}>
                Disk versions
              </Link>
            </Section>
          ) : null}
          {s.kind === "pod" ? <SessionConnections tenantId={tenantId} sessionId={sessionId} agentId={agentId} /> : null}
          <Section title="Other sessions in it">
            {others.length ? (
              <ul className="grid gap-1 text-sm">
                {others.map((session) => (
                  <li key={session.id} className="break-all">
                    <Link className="underline" to={sessionPath(session.id)}>
                      {session.id}
                    </Link>
                    {session.activeTurnId ? <span className="text-muted-foreground"> · running a turn</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No other session runs in it.</p>
            )}
            <p className="text-xs text-muted-foreground">
              A reset, a restore or a secret change on the workspace applies to every session in it.
            </p>
          </Section>
        </>
      ) : null}
    </div>
  );
}

/**
 * The connections the workspace's sandbox opened while this session had a turn running. They
 * are the workspace's: another session's turn may have been running too, and each row says so.
 * Reads the workspace's `workspace.egress` events and keeps those naming this session; the
 * newest 50.
 */
function SessionConnections({
  tenantId,
  sessionId,
  agentId,
}: {
  tenantId: string;
  sessionId: string;
  agentId: string;
}) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const types = ["workspace.egress"] as const;
      const events = await sdk.workspaces.events(agentId, { types, signal });
      const mine = events
        .map((event) => egressOf(event))
        .filter((egress) => egress?.runningTurns?.some((turn) => turn.sessionId === sessionId));
      // One read holds at most the Tenant's Runtime limit of event items: the read was cut short
      // when one more, from after its last event, finds any.
      const last = events.at(-1);
      const truncated =
        last !== undefined &&
        (await sdk.workspaces.events(agentId, { types, from: last.seq + 1, signal })).length > 0;
      return { rows: mine.slice(-50).reverse(), truncated };
    },
    [sdk, agentId, sessionId],
  );
  const read = useRead(load);
  return (
    <Section
      title="Connections during this session's turns"
      actions={
        <Button variant="outline" size="sm" disabled={read.pending} onClick={read.reload}>
          Refresh
        </Button>
      }
    >
      <p className="text-xs text-muted-foreground">
        Every connection is the workspace's. Sessions in it run their turns at once, so a connection
        opened while this session's turn ran may belong to another session's turn.
      </p>
      <ReadState
        {...read}
        onRetry={read.reload}
        empty={read.data?.rows.length ? undefined : "No connection opened during its turns."}
      />
      {read.data?.rows.map((egress, index) =>
        egress ? <EgressRow key={`${egress.startedAt}:${index}`} egress={egress} sessionId={sessionId} /> : null,
      )}
      {read.data?.truncated ? (
        <Link className="text-xs underline" to={workspacePath(agentId, "activity")}>
          Older connections: the workspace's activity
        </Link>
      ) : null}
    </Section>
  );
}
