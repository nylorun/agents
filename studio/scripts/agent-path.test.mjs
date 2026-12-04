import assert from "node:assert/strict";
import test from "node:test";
import {
  agentPath,
  agentRoute,
  legacyRedirect,
  sessionPath,
  sessionRoute,
  tenantPath,
  tenantTabOf,
  workspacePath,
  workspaceRoute,
  workspaceTabOf,
} from "../web/src/agent-path.ts";

test("a workspace's page is one percent-encoded segment, opened on a tab", () => {
  assert.equal(workspacePath("users/alice/triage"), "/workspaces/users%2Falice%2Ftriage");
  assert.equal(workspacePath("team/build", "sessions"), "/workspaces/team%2Fbuild");
  assert.equal(workspacePath("team/build", "disk"), "/workspaces/team%2Fbuild?tab=disk");
});

test("an agent's page names its version and view; a session has one page", () => {
  assert.equal(agentPath(), "/agents");
  assert.equal(agentPath("triage"), "/agents/triage");
  assert.equal(agentPath("team/triage", 3), "/agents/team%2Ftriage?version=3");
  assert.equal(agentPath("triage", 3, "source"), "/agents/triage?version=3&view=source");
  assert.equal(agentPath("triage", undefined, "spec"), "/agents/triage");
  assert.equal(agentPath("triage", 2, "sessions"), "/agents/triage?version=2&view=sessions");
  assert.equal(sessionPath("wf_a/b"), "/sessions/wf_a%2Fb");
});

test("the Tenant's page opens on its status; the agents are no longer a tab of it", () => {
  assert.equal(tenantPath(), "/tenant");
  assert.equal(tenantPath("status"), "/tenant");
  assert.equal(tenantPath("policy"), "/tenant?tab=policy");
  assert.equal(tenantTabOf("keys"), "keys");
  assert.equal(tenantTabOf("manifests"), undefined);
  assert.equal(tenantTabOf("nope"), undefined);
  assert.equal(tenantTabOf(null), undefined);
});

test("a workspace opens on its sessions, and the tabs it had before open where they live now", () => {
  assert.equal(workspaceTabOf(null), undefined);
  assert.equal(workspaceTabOf("disk"), "disk");
  assert.equal(workspaceTabOf("overview"), "sessions");
  assert.equal(workspaceTabOf("details"), "sessions");
  assert.equal(workspaceTabOf("secrets"), "vault");
  // A workspace has no manifest, triggers or memory tab: those open its sessions.
  for (const gone of ["setup", "manifest", "triggers", "memory"]) assert.equal(workspaceTabOf(gone), "sessions");
  assert.equal(workspaceTabOf("events"), "activity");
  assert.equal(workspaceTabOf("artifacts"), "files");
  assert.equal(workspaceTabOf("nope"), undefined);
});

test("a route names a list, one item, or a segment that is not found", () => {
  assert.deepEqual(agentRoute("/agents"), { kind: "list" });
  assert.deepEqual(agentRoute("/agents/"), { kind: "list" });
  assert.deepEqual(agentRoute("/agents/team%2Fbuild"), { kind: "agent", id: "team/build" });
  assert.deepEqual(agentRoute("/agents/%E0"), { kind: "invalid", segment: "%E0" });
  assert.equal(agentRoute("/agents/team/sessions/s1"), undefined);
  assert.equal(agentRoute("/sessions"), undefined);
  assert.deepEqual(workspaceRoute("/workspaces"), { kind: "list" });
  assert.deepEqual(workspaceRoute("/workspaces/ws_1"), { kind: "workspace", id: "ws_1" });
  assert.deepEqual(workspaceRoute("/workspaces/%E0"), { kind: "invalid", segment: "%E0" });
  assert.deepEqual(sessionRoute("/sessions/"), { kind: "list" });
  assert.deepEqual(sessionRoute("/sessions/s%2F1"), { kind: "session", id: "s/1" });
  assert.equal(sessionRoute("/agents"), undefined);
});

test("Studio opens on its sessions; a session's page under its workspace is its own page now", () => {
  assert.equal(legacyRedirect("/", ""), "/sessions");
  assert.equal(legacyRedirect("/", "?embed=1"), "/sessions?embed=1");
  assert.equal(legacyRedirect("/sessions", ""), undefined);
  assert.equal(legacyRedirect("/sessions/s1", ""), undefined);
  assert.equal(
    legacyRedirect("/agents/team%2Fbuild/sessions/s%2F1", "?inspector=usage&embed=1"),
    "/sessions/s%2F1?inspector=usage&embed=1",
  );
});

test("the workspaces' links from when they lived at /agents open them at /workspaces", () => {
  assert.equal(legacyRedirect("/agents/team%2Fbuild", "?tab=disk"), "/workspaces/team%2Fbuild?tab=disk");
  assert.equal(legacyRedirect("/agents/team%2Fbuild", "?tab=secrets"), "/workspaces/team%2Fbuild?tab=secrets");
  assert.equal(legacyRedirect("/agents", "?state=failing&label=a%3Db"), "/workspaces?state=failing&label=a%3Db");
  // With no workspace tab or filter, they are the agents.
  assert.equal(legacyRedirect("/agents/triage", "?version=2"), undefined);
  assert.equal(legacyRedirect("/agents", ""), undefined);
});

test("old Environment, Credentials, vault and sandbox links open the workspace's page", () => {
  assert.equal(legacyRedirect("/environments/team%2Fbuild", "?tab=disk"), "/workspaces/team%2Fbuild?tab=disk");
  assert.equal(
    legacyRedirect("/environments", "?selected=team%2Fbuild&tab=secrets"),
    "/workspaces/team%2Fbuild?tab=vault",
  );
  assert.equal(
    legacyRedirect("/environments", "?selected=team%2Fbuild&tab=details&label=a%3Db"),
    "/workspaces/team%2Fbuild?label=a%3Db",
  );
  assert.equal(legacyRedirect("/environments", "?label=a%3Db"), "/workspaces?label=a%3Db");
  assert.equal(legacyRedirect("/environments", ""), "/workspaces");
  assert.equal(
    legacyRedirect("/settings/credentials", "?environment=team%2Fbuild"),
    "/workspaces/team%2Fbuild?tab=vault",
  );
  assert.equal(
    legacyRedirect("/vault", "?environment=team%2Fbuild&embed=1"),
    "/workspaces/team%2Fbuild?tab=vault&embed=1",
  );
  assert.equal(legacyRedirect("/settings/credentials", ""), "/workspaces");
  assert.equal(legacyRedirect("/sandboxes", "?label=a%3Db"), "/workspaces?label=a%3Db");
});

test("the settings pages before open the Tenant's page; its manifests tab opens the agents", () => {
  assert.equal(legacyRedirect("/settings", ""), "/tenant");
  assert.equal(legacyRedirect("/settings/overview", "?embed=1"), "/tenant?embed=1");
  assert.equal(legacyRedirect("/settings/models", ""), "/tenant?tab=models");
  assert.equal(legacyRedirect("/tenant", "?tab=manifests"), "/agents");
  assert.equal(
    legacyRedirect("/tenant", "?tab=manifests&selected=team%2Ftriage&version=3&view=source"),
    "/agents/team%2Ftriage?version=3&view=source",
  );
  assert.equal(legacyRedirect("/agent-manifests", ""), "/agents");
  assert.equal(legacyRedirect("/agent-manifests", "?selected=triage"), "/agents/triage");
  assert.equal(legacyRedirect("/agent-manifests/triage", ""), "/agents/triage");
  assert.equal(legacyRedirect("/agent-manifests/triage", "?version=3&embed=1"), "/agents/triage?version=3&embed=1");
  assert.equal(legacyRedirect("/agent-manifests/%E0", ""), undefined);
  assert.equal(legacyRedirect("/tenant", ""), undefined);
  assert.equal(legacyRedirect("/tenant", "?tab=models"), undefined);
});
