import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Tabs as TabsPrimitive } from "radix-ui";
import { createTenantClient, createTenantManagementClient } from "@/proxy-client";
import { rejectionOf, useRead } from "@/resources/reads";
import { sessionPath, type SandboxTab } from "@/agent-path";
import { attentionOf, computeOf, keepText, othersOnItNote } from "@/sandbox-list";
import { coverageCounts, type Coverage } from "@/credential-coverage";
import { fullTime } from "@/time-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Metadata, ReadState } from "@/components/resource-layout";
import { CoverageList } from "@/components/coverage-list";
import { ActionMenu, type MenuAction } from "@/components/data-table";
import { AgentVersionLink, SandboxState, Section, date } from "@/components/sandbox-parts";
import { EgressRow, egressOf } from "@/components/sandbox-egress";
import { SandboxFiles } from "@/components/sandbox-files";
import { SandboxDisk } from "@/components/sandbox-disk";
import { SandboxActivity } from "@/components/sandbox-activity";
import { SandboxSecrets } from "@/components/sandbox-secrets";
import type { ManifestVersion as PinnedVersion } from "@/manifest/model";

const TAB_LABELS: Record<SandboxTab, string> = {
  overview: "Overview",
  files: "Files",
  disk: "Disk",
  activity: "Activity",
  secrets: "Secrets",
};

const tabTrigger =
  "shrink-0 border-b-2 border-transparent px-0 pb-2 text-sm font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:text-foreground data-[state=active]:border-primary data-[state=active]:text-foreground";

/**
 * A session's Agent tab, Sandbox view (protocol 21): the sandbox the session owns, or, for a
 * subagent's or a flow's session, the sandbox of the session that opened it (`sandboxOf`). It shows
 * its state, whether it is kept, the agent version it was last pointed at beside the one the
 * session pinned, what its MCP servers get from the session's secrets, and the connections it
 * opened; with tabs for its files, disk versions, activity and secrets. Its ⋯ keeps the session,
 * stops its compute or resets its disk.
 */
export function SessionSandboxPanel({
  tenantId,
  sessionId,
  sandboxOf,
  version,
}: {
  tenantId: string;
  sessionId: string;
  /** The session whose sandbox it runs on: its own id, or the session that opened it. */
  sandboxOf: string;
  /** The agent version the session pinned, when known. */
  version?: PinnedVersion;
}) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const management = useMemo(() => createTenantManagementClient(tenantId), [tenantId]);
  const owner = sandboxOf;
  const load = useCallback((signal: AbortSignal) => sdk.sandboxes.get(owner, { signal }), [sdk, owner]);
  const read = useRead(load);
  const s = read.data;
  const name = s?.agent?.name;
  const pointed = s?.agent?.version;
  // The version it was last pointed at, whole: the Secrets tab reads its slots' uses.
  const loadManifest = useCallback(
    async (signal: AbortSignal) =>
      name === undefined || pointed === undefined
        ? undefined
        : await sdk.agents.get(name, pointed, { signal }).catch(() => undefined),
    [sdk, name, pointed],
  );
  const manifest = useRead(loadManifest).data;
  // A Runtime without credential coverage shows none.
  const loadCoverage = useCallback(
    async (): Promise<Coverage | undefined> =>
      version === undefined
        ? undefined
        : management.coverage({ agent: `${version.name}@${version.version}`, session: owner }).then(
            (coverage) => (Array.isArray(coverage.entries) ? coverage : undefined),
            () => undefined,
          ),
    [management, owner, version],
  );
  const coverage = useRead(loadCoverage).data;
  const counts = coverage ? coverageCounts(coverage) : undefined;
  const [tab, setTab] = useState<SandboxTab>("overview");
  const [revision, setRevision] = useState(0);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState<{ message: string; fix?: string }>();
  const [notice, setNotice] = useState("");
  // A change made inside a tab reads the sandbox again and keeps the tab, with its notice; the
  // header's Refresh and its actions read every tab again.
  const { reload } = read;
  const changed = useCallback(() => {
    reload();
    setRevision((n) => n + 1);
  }, [reload]);

  async function act(what: "stop" | "reset" | "keep" | "release"): Promise<void> {
    if (!s) return;
    if (
      what === "release" &&
      !window.confirm(
        `Stop keeping session ${owner}? Once unused for the Tenant's retention, it is deleted with its sandbox and its secrets.`,
      )
    )
      return;
    if (
      what === "reset" &&
      !window.confirm(
        `Reset session ${owner}'s disk? Its pod starts again on a new, empty volume, with its setup and input files; the old volume is deleted.${othersOnItNote(s)}`,
      )
    )
      return;
    setActing(true);
    setActionError(undefined);
    setNotice("");
    try {
      if (what === "keep" || what === "release") {
        await sdk.patchSession(owner, { keep: what === "keep" });
        setNotice(what === "keep" ? `Session ${owner} is kept until it is deleted.` : `Session ${owner} is no longer kept.`);
      } else {
        await (what === "stop" ? sdk.sandboxes.stop(owner) : sdk.sandboxes.reset(owner));
        setNotice(what === "stop" ? "Stopped its compute." : "Reset its disk.");
      }
      changed();
    } catch (cause) {
      // Such as `409 sandbox_busy` while a turn runs on it: cancel the turn first.
      const rejection = rejectionOf(cause);
      setActionError({ message: rejection.message, ...(rejection.fix ? { fix: rejection.fix } : {}) });
    } finally {
      setActing(false);
    }
  }

  const actions: MenuAction[] = s
    ? [
        s.keep
          ? { label: "Stop keeping it…", onSelect: () => void act("release"), disabled: acting }
          : { label: "Keep until deleted", onSelect: () => void act("keep"), disabled: acting },
        ...(s.kind === "pod"
          ? [
              { label: "Stop compute", onSelect: () => void act("stop"), disabled: acting },
              { label: "Reset disk…", onSelect: () => void act("reset"), disabled: acting },
            ]
          : []),
      ]
    : [];
  const tabs = s ? (Object.keys(TAB_LABELS) as SandboxTab[]).filter((key) => key !== "disk" || s.kind !== "none") : [];
  const others = s?.sessions.filter((session) => session.id !== owner) ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        {s ? (
          <>
            <Badge variant="outline">{s.kind}</Badge>
            <SandboxState state={s.state} title={attentionOf(s)} />
            <span className="text-xs text-muted-foreground" title={s.deleteAt ? fullTime(s.deleteAt) : undefined}>
              {keepText(s)}
            </span>
          </>
        ) : null}
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" disabled={read.pending} onClick={changed}>
            Refresh
          </Button>
          {s ? <ActionMenu label="Sandbox actions" actions={actions} bordered /> : null}
        </div>
      </div>
      {owner !== sessionId ? (
        <p className="border-b px-4 py-2 text-sm text-muted-foreground">
          This session runs on the sandbox of{" "}
          <Link className="font-mono underline underline-offset-4" to={sessionPath(owner)}>
            {owner}
          </Link>
          , the session that opened it: its disk, its secrets and its retention are that session's.
        </p>
      ) : null}
      {actionError ? (
        <div role="alert" className="space-y-1 border-b px-4 py-2 text-sm break-words">
          <p className="text-destructive">{actionError.message}</p>
          {actionError.fix ? (
            <p>
              <span className="font-medium">Fix: </span>
              {actionError.fix}
            </p>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="border-b px-4 py-2 text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      <ReadState {...read} onRetry={read.reload} />
      {s ? (
        <TabsPrimitive.Root value={tab} onValueChange={(value) => setTab(value as SandboxTab)}>
          <TabsPrimitive.List aria-label="Sandbox tabs" className="flex gap-5 overflow-x-auto border-b px-4 pt-2">
            {tabs.map((key) => (
              <TabsPrimitive.Trigger key={key} value={key} className={tabTrigger}>
                {TAB_LABELS[key]}
              </TabsPrimitive.Trigger>
            ))}
          </TabsPrimitive.List>
          <TabsPrimitive.Content value="overview" className="space-y-4 p-4">
            <Section title="What it runs">
              <Metadata
                entries={[
                  ["Session opened on", version ? `${version.name} v${version.version}` : "—"],
                  [
                    "Its sandbox runs",
                    <span>
                      <AgentVersionLink sandbox={s} />
                      {version && s.agent && (version.name !== s.agent.name || version.version !== s.agent.version)
                        ? " — not the version this session pinned"
                        : ""}
                    </span>,
                  ],
                  ["Harness", s.recipe?.harness ?? "—"],
                  [
                    "Sandbox",
                    s.kind === "none"
                      ? "None: secrets only"
                      : `Pod · ${computeOf(s)}${s.recipe?.resources ? ` · ${s.recipe.resources.cpus} CPU · ${s.recipe.resources.memory}` : ""}`,
                  ],
                  [
                    "Allowed hosts",
                    s.kind === "none"
                      ? "—"
                      : s.recipe?.network?.allowedHosts?.length
                        ? s.recipe.network.allowedHosts.join(", ")
                        : "None",
                  ],
                  ["Its own computer settings", s.computer ? "Yes: they replace its version's" : "None: its version's"],
                  ["Last used", date(s.lastUsedAt)],
                ]}
              />
            </Section>
            {coverage && coverage.entries.length > 0 ? (
              <Section
                title={`What its tools get${counts ? ` · ${counts.covered} of ${coverage.entries.length} covered` : ""}`}
                actions={
                  <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setTab("secrets")}>
                    Open its secrets
                  </Button>
                }
              >
                <CoverageList coverage={coverage} />
              </Section>
            ) : null}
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
              </Section>
            ) : null}
            {s.kind === "pod" ? <SessionConnections tenantId={tenantId} owner={owner} sessionId={sessionId} /> : null}
            <Section title="Subagents and flows on it">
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
                <p className="text-sm text-muted-foreground">No subagent or flow session runs on it.</p>
              )}
            </Section>
          </TabsPrimitive.Content>
          <TabsPrimitive.Content key={`files:${revision}`} value="files">
            <SandboxFiles tenantId={tenantId} sandbox={s} />
          </TabsPrimitive.Content>
          {s.kind === "none" ? null : (
            <TabsPrimitive.Content key={`disk:${revision}`} value="disk">
              <SandboxDisk tenantId={tenantId} sandbox={s} onChanged={reload} />
            </TabsPrimitive.Content>
          )}
          <TabsPrimitive.Content key={`activity:${revision}`} value="activity">
            <SandboxActivity tenantId={tenantId} sandbox={s} />
          </TabsPrimitive.Content>
          <TabsPrimitive.Content key={`secrets:${revision}`} value="secrets">
            <SandboxSecrets tenantId={tenantId} sandbox={s} manifest={manifest?.manifest} onChanged={reload} />
          </TabsPrimitive.Content>
        </TabsPrimitive.Root>
      ) : null}
    </div>
  );
}

/**
 * The connections the sandbox opened while this session had a turn running. They are the
 * sandbox's: a subagent's or a flow's turn may have been running too, and each row says so. Reads
 * its `sandbox.egress` events and keeps those naming this session; the newest 50.
 */
function SessionConnections({
  tenantId,
  owner,
  sessionId,
}: {
  tenantId: string;
  owner: string;
  sessionId: string;
}) {
  const sdk = useMemo(() => createTenantClient(tenantId), [tenantId]);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const types = ["sandbox.egress"] as const;
      const events = await sdk.sandboxes.events(owner, { types, signal });
      const mine = events
        .map((event) => egressOf(event))
        .filter((egress) => egress?.runningTurns?.some((turn) => turn.sessionId === sessionId));
      // One read holds at most the Tenant's Runtime limit of event items: the read was cut short
      // when one more, from after its last event, finds any.
      const last = events.at(-1);
      const truncated =
        last !== undefined && (await sdk.sandboxes.events(owner, { types, from: last.seq + 1, signal })).length > 0;
      return { rows: mine.slice(-50).reverse(), truncated };
    },
    [sdk, owner, sessionId],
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
        Every connection is the sandbox's. Its subagents and flows run their turns on it too, so a
        connection opened while this session's turn ran may belong to one of theirs.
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
        <p className="text-xs text-muted-foreground">Older connections are on the Activity tab.</p>
      ) : null}
    </Section>
  );
}
