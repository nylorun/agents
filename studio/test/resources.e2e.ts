import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { startStudioServer } from "../dist/server.js";
import {
  resourceRuntime,
  TENANT,
  SESSION,
  AGENT,
  ASKING,
  POD,
  INPUT_ARTIFACT,
} from "./support/resource-runtime.ts";

async function withStudio(
  run: (
    page: Page,
    base: string,
    requests: Awaited<ReturnType<typeof resourceRuntime>>["requests"],
  ) => Promise<void>,
  mobile = false,
  mutates = false,
  options: Parameters<typeof resourceRuntime>[0] = {},
) {
  const runtime = await resourceRuntime(options);
  const studio = await startStudioServer({
    runtimeUrl: runtime.url,
    adminKey: "e".repeat(64),
    port: 0,
    webRoot: fileURLToPath(new URL("../dist/web", import.meta.url)),
    log: () => {},
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
      acceptDownloads: true,
    });
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await run(page, studio.url + `/tenants/${TENANT}`, runtime.requests);
    assert.deepEqual(errors, []);
    if (!mutates)
      assert.deepEqual(
        runtime.requests.filter(
          (r) =>
            r.method !== "GET" &&
            !r.path.endsWith("/links") &&
            r.path !== "/v1/tenant/credential-coverage" &&
            // Studio's server records the loopback sign-in itself: not a resource.
            r.path !== "/v1/tenant/audit/studio-sign-in",
        ),
        [],
        "resource browsing never mutates a session, workspace or artifact",
      );
    assert.equal(
      runtime.requests.filter((r) => r.path === "/v1/artifacts").length,
      0,
      "never fetch an unbounded tenant artifact list",
    );
  } finally {
    await browser.close();
    await studio.close();
    runtime.close();
  }
}

const encoded = encodeURIComponent(AGENT);
const sidebarOf = (page: Page) => page.locator("[data-sidebar=sidebar]");

/** Waits until `check` holds, as Playwright waits for the page. */
async function waitFor(check: () => boolean, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out waiting for the Runtime request");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("Workspaces: the sidebar keeps the kept ones, and the list sorts, counts who waits and filters by state, agent, owner, keep and metadata", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base);
    // Studio opens on its sessions; the sidebar lists the kept workspaces, and counts the others.
    await page.waitForURL((url) => url.pathname.endsWith("/sessions") && url.search === "");
    const sidebar = sidebarOf(page);
    await sidebar.getByRole("link", { name: `${ASKING} · Input required · 1 session needs attention`, exact: true }).waitFor();
    await sidebar.getByRole("link", { name: `${AGENT} · Sleeping`, exact: true }).waitFor();
    assert.equal(await sidebar.getByRole("link", { name: new RegExp(`^${POD} `, "u") }).count(), 0);
    await sidebar.getByRole("link", { name: "1 made by sessions", exact: true }).waitFor();
    await sidebar.getByRole("button", { name: `New session in ${AGENT}` }).waitFor({ state: "attached" });
    await sidebar.getByRole("link", { name: /^Workspaces/u }).click();
    await page.waitForURL((url) => url.pathname.endsWith("/workspaces") && url.search === "");
    // The whole list, as the session list: no pages to load.
    await page.getByRole("link", { name: AGENT, exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path === "/v1/workspaces"));
    assert.equal(requests.filter((r) => r.path.startsWith("/v1/workspaces?")).length, 0);
    await page.getByText("3 workspaces", { exact: true }).waitFor();
    // How many of a workspace's sessions wait on a person.
    await page.locator("tbody tr", { hasText: ASKING }).getByText("1 waiting", { exact: true }).waitFor();
    await page.getByRole("searchbox", { name: "Search workspaces" }).fill("pod");
    await page.getByRole("link", { name: AGENT, exact: true }).waitFor({ state: "detached" });
    await page.getByText("1 of 3 workspaces", { exact: true }).waitFor();
    await page.getByRole("searchbox", { name: "Search workspaces" }).fill("");
    // Input required sorts first; each row names the agent version its sandbox runs, and its kind.
    const first = page.locator("tbody tr").first();
    await first.getByRole("link", { name: ASKING, exact: true }).waitFor();
    await first.getByText("Input required", { exact: true }).waitFor();
    await first.getByText("analyst-box@3", { exact: true }).waitFor();
    await first.getByText("none", { exact: true }).waitFor();
    await page.locator("tbody tr", { hasText: AGENT }).getByText("analyst-box@2", { exact: true }).waitFor();
    // One a session made for itself is not kept.
    await page.locator("tbody tr", { hasText: POD }).getByText("pod · own", { exact: true }).waitFor();
    // Filters: a state, an agent, an owner, whether it is kept, a metadata entry.
    await page.getByRole("button", { name: "Filter by state" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Input required 1" }).click();
    await page.waitForURL(/\/workspaces\?state=input_required$/u);
    await page.getByRole("link", { name: AGENT, exact: true }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Filter by state" }).click();
    await page.getByRole("menuitemcheckbox", { name: "All states" }).click();
    await page.getByRole("button", { name: "Filter by owner" }).click();
    await page.getByRole("menuitemcheckbox", { name: "No owner guard 2" }).click();
    await page.waitForURL(/owner=-/u);
    await page.getByRole("link", { name: ASKING, exact: true }).waitFor({ state: "detached" });
    await page.goto(base + "/workspaces?keep=false");
    await page.getByRole("link", { name: POD, exact: true }).waitFor();
    await page.getByText("1 of 3 workspaces", { exact: true }).waitFor();
    // An agent in the table filters on it.
    await page.goto(base + "/workspaces");
    await page.locator("tbody tr", { hasText: POD }).getByRole("button", { name: "pod-box@1" }).click();
    await page.waitForURL(/\/workspaces\?manifest=pod-box$/u);
    await page.getByText("1 of 3 workspaces", { exact: true }).waitFor();
    await page.goto(base + "/workspaces");
    await page
      .locator("tbody tr", { hasText: AGENT })
      .getByRole("button", { name: "project=build" })
      .click();
    await page.waitForURL(/label=project%3Dbuild/u);
    await page.getByRole("link", { name: ASKING, exact: true }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Remove label filter project=build" }).click();
    await page.getByRole("link", { name: ASKING, exact: true }).waitFor();
    // A row opens the workspace's page.
    await page.getByRole("link", { name: AGENT, exact: true }).click();
    await page.waitForURL(/\/workspaces\/team%2Fbuild$/u);
    await page.getByRole("heading", { name: AGENT, exact: true }).waitFor();
  });
});

test("a workspace's page: its header and actions, then its sessions, vault, activity and files, one tab each", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base + `/workspaces/${encoded}`);
    await page.getByRole("heading", { name: AGENT, exact: true }).waitFor();
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Workspaces", exact: true }).waitFor();
    // The agent version its sandbox was last pointed at, whether it is kept, its kind and metadata.
    const version = page.getByRole("link", { name: "analyst-box v2", exact: true });
    assert.equal(await version.getAttribute("href"), `${new URL(base).pathname}/agents/analyst-box?version=2`);
    await page.getByText("kept", { exact: true }).waitFor();
    await page.getByText("project=build", { exact: true }).waitFor();
    await page.getByRole("main").getByRole("button", { name: "New session", exact: true }).waitFor();
    // It opens on its sessions; none is special.
    await page.getByRole("tab", { name: "Sessions", exact: true, selected: true }).waitFor();
    assert.deepEqual(
      await page.getByRole("tablist", { name: "Workspace tabs" }).getByRole("tab").allTextContents(),
      ["Sessions", "Files", "Disk", "Activity", "Vault"],
    );
    await page.getByRole("link", { name: "s-other", exact: true }).waitFor();
    await page.locator("tbody tr", { hasText: "s-other" }).getByText("running", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Filter by status" }).click();
    await page.getByRole("menuitemradio", { name: "idle" }).click();
    await page.getByRole("link", { name: "s-other", exact: true }).waitFor({ state: "detached" });
    await page.getByText("1 of 2 sessions", { exact: true }).waitFor();
    // A pod can be stopped and reset; a kept workspace can stop being kept.
    await page.getByRole("button", { name: "More actions" }).click();
    for (const name of ["Edit metadata and owner…", "Stop keeping it…", "Stop compute", "Reset disk…", "Delete workspace…"])
      await page.getByRole("menuitem", { name, exact: true }).waitFor();
    await page.keyboard.press("Escape");
    // The vault: the slots its agent version declares, and whether each holds a value.
    await page.getByRole("tab", { name: "Vault", exact: true }).click();
    await page.waitForURL(/tab=vault/u);
    const slot = page.locator("tbody tr", { hasText: "github" });
    await slot.getByText("MCP server github", { exact: true }).waitFor();
    await slot.getByText("Set", { exact: false }).waitFor();
    await slot.click();
    const details = page.getByRole("dialog", { name: "github" });
    await details.getByText("From the manifest", { exact: true }).waitFor();
    await details.getByText("https://api.githubcopilot.com/mcp/", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    // Its activity, read again by the header's Refresh.
    await page.getByRole("tab", { name: "Activity", exact: true }).click();
    await page.getByRole("cell", { name: "workspace.created" }).waitFor();
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.getByRole("cell", { name: "workspace.attached" }).waitFor();
    await page.getByRole("tab", { name: "Activity", exact: true, selected: true }).waitFor();
    const events = requests.filter((r) => r.path.startsWith("/v1/workspaces/team%2Fbuild/events")).map((r) => r.path);
    assert.equal(events[0], "/v1/workspaces/team%2Fbuild/events?from=0");
    // Its files: every session's in it, and its uploads, in one read.
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    await page.getByRole("cell", { name: "report.html", exact: true }).click();
    await page.getByText("Report version 2", { exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path === `/v1/artifacts?workspace=${encoded}`));
    await page.keyboard.press("Escape");
    // A session's page links back to its workspace.
    await page.getByRole("tab", { name: "Sessions", exact: true }).click();
    await page.getByRole("link", { name: SESSION, exact: true }).click();
    await page.waitForURL(new RegExp(`/sessions/${SESSION}$`, "u"));
    await page.getByRole("link", { name: `Workspace: ${AGENT}`, exact: true }).click();
    await page.waitForURL(/\/workspaces\/team%2Fbuild$/u);
    await page.getByRole("tab", { name: "Sessions", exact: true, selected: true }).waitFor();
    // A workspace without a sandbox has no disk, nothing to stop or reset.
    await page.goto(base + `/workspaces/${ASKING}`);
    await page.getByRole("tab", { name: "Vault", exact: true }).waitFor();
    assert.equal(await page.getByRole("tab", { name: "Disk", exact: true }).count(), 0);
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Edit metadata and owner…" }).waitFor();
    for (const name of ["Stop compute", "Reset disk…"])
      assert.equal(await page.getByRole("menuitem", { name, exact: true }).count(), 0, name);
    await page.keyboard.press("Escape");
  });
});

test("a session's Agent tab, under Workspace, shows where it runs: the version it opened on, coverage, disk and the other sessions", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base + `/sessions/${SESSION}?inspector=agent&view=workspace`);
    await page.getByRole("tab", { name: "Agent", exact: true, selected: true }).waitFor();
    await page.getByRole("tab", { name: "Workspace", exact: true, selected: true }).waitFor();
    const panel = page.getByRole("tabpanel", { name: "Workspace" });
    await panel.getByText("analyst-box v2", { exact: true }).waitFor();
    await panel.getByText("analyst-box@2", { exact: true }).waitFor();
    // The coverage its tools get from the workspace's vault.
    await panel.getByText("MCP server github", { exact: true }).waitFor();
    await panel.getByText("Covered", { exact: true }).waitFor();
    await panel.getByText("Sends github", { exact: true }).waitFor();
    const coverage = requests.find((r) => r.path === "/v1/tenant/credential-coverage");
    const { requestId: _id, ...checked } = coverage?.body as Record<string, unknown>;
    assert.deepEqual(checked, { agent: "analyst-box@2", workspace: AGENT });
    // Its disk, and the other session in it.
    await panel.getByText("v2", { exact: true }).waitFor();
    await panel.getByRole("link", { name: "s-other", exact: true }).waitFor();
    await panel.getByText("running a turn", { exact: false }).waitFor();
    // It only reads: what changes a workspace is on its page.
    for (const name of ["Reset", "Restore", "Snapshot disk", "Add credential"])
      assert.equal(await panel.getByRole("button", { name, exact: true }).count(), 0, name);
    // The tabs a session had before open it too.
    for (const query of ["inspector=environment", "inspector=manifest&view=deployed"]) {
      await page.goto(base + `/sessions/${SESSION}?${query}`);
      await page.getByRole("tab", { name: "Agent", exact: true, selected: true }).waitFor();
      await page.getByRole("tab", { name: "Workspace", exact: true, selected: true }).waitFor();
    }
    await page.getByRole("tabpanel", { name: "Workspace" }).getByRole("link", { name: "Disk versions", exact: true }).click();
    await page.waitForURL(/\/workspaces\/team%2Fbuild\?tab=disk$/u);
    await page.getByRole("tab", { name: "Disk", exact: true, selected: true }).waitFor();
  });
});

test("a flow agent's page draws its stages atop its harness, also through the Tenant's Manifests tab before", async () => {
  await withStudio(async (page, base) => {
    for (const path of ["/agents/digest", "/tenant?tab=manifests&selected=digest"]) {
      await page.goto(base + path);
      await page.waitForURL(/\/agents\/digest$/u);
      const flow = page.getByRole("region", { name: "Flow", exact: true });
      const diagram = flow.getByRole("img", { name: "The flow's stages as a diagram" });
      await diagram.waitFor();
      for (const label of ["Start", "fetch", "file_report", "End"]) await diagram.getByText(label, { exact: true }).waitFor();
      await flow.getByText("Its stages, top to bottom, as v1 declares them", { exact: true }).waitFor();
      await flow.getByText("1 agent stage and 1 tool stage", { exact: false }).waitFor();
      // The flow's agents follow, one line each.
      await page.getByRole("region", { name: "Stages", exact: true }).getByRole("button", { name: /fetch/u }).waitFor();
    }
  });
});

test("agents are one table; a row opens the agent beside it as a readable spec, on any version, with its workspaces and sessions", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base);
    await sidebarOf(page).getByRole("link", { name: /^Agents/u }).click();
    await page.waitForURL((url) => url.pathname.endsWith("/agents") && url.search === "");
    const row = page.locator("tbody tr", { hasText: "analyst-box" });
    await row.getByText("v3", { exact: true }).waitFor();
    await row.getByText("Answers questions about data.", { exact: true }).waitFor();
    await page.getByText("2 agents", { exact: true }).waitFor();
    // Filters on top: only pod-box gives its sessions a pod now.
    await page.getByRole("button", { name: "Filter by kind" }).click();
    await page.getByRole("menuitemradio", { name: "pod" }).click();
    await page.getByText("1 of 2 agents", { exact: true }).waitFor();
    await row.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Filter by kind" }).click();
    await page.getByRole("menuitemradio", { name: "Any" }).click();
    await page.getByRole("searchbox", { name: "Search agents" }).fill("pod");
    await page.getByText("1 of 2 agents", { exact: true }).waitFor();
    await page.getByRole("searchbox", { name: "Search agents" }).fill("");
    // A row opens the agent beside the list, on its latest version.
    await row.getByRole("button", { name: "analyst-box", exact: true }).click();
    await page.waitForURL(/\/agents\/analyst-box$/u);
    const pane = page.getByRole("complementary", { name: "analyst-box" });
    await pane.getByRole("heading", { name: "analyst-box", exact: true }).waitFor();
    await pane.getByText(/^v3 · latest · from folder · saved /u).waitFor();
    await pane.getByRole("heading", { name: "Harness", exact: true }).waitFor();
    await pane.getByRole("heading", { name: "Runtime", exact: true }).waitFor();
    await pane.getByRole("region", { name: "Instructions" }).getByText("Analyse the data.", { exact: true }).waitFor();
    await pane
      .getByRole("region", { name: "Triggers" })
      .getByText("Mondays at 08:00, Europe/Berlin → Session kpi", { exact: true })
      .waitFor();
    // A line opens its part of the manifest.
    const server = pane.getByRole("region", { name: "MCP servers" }).getByRole("button", { name: /^github/u });
    // The tool policy rule on its server is noted beside it; it is edited on the Tool policy tab.
    await server.getByText("Deny delete_repository: Repositories are deleted by people", { exact: false }).waitFor();
    await server.click();
    assert.equal(await server.getAttribute("aria-expanded"), "true");
    await pane.getByText('"type": "streamable-http"', { exact: false }).waitFor();
    // The workspaces whose sandbox runs it, on whichever version, each linked to its page.
    await pane.getByRole("link", { name: `${AGENT} v2` }).waitFor();
    await pane.getByRole("link", { name: `${ASKING} v3` }).waitFor();
    // Another version.
    await pane.getByRole("button", { name: "Filter by version" }).click();
    await page.getByRole("menuitemradio", { name: "v2" }).click();
    await page.waitForURL(/\/agents\/analyst-box\?version=2$/u);
    await pane.getByText(/^v2 of 3 · from folder · saved /u).waitFor();
    assert.ok(requests.some((r) => r.path === "/v1/agents/analyst-box/versions/2"));
    await pane.getByRole("button", { name: "analyst-box actions" }).click();
    await page.getByRole("menuitem", { name: "New session on v2…" }).waitFor();
    await page.getByRole("menuitem", { name: "New workspace from v2…" }).waitFor();
    await page.keyboard.press("Escape");
    // Nothing edits an agent here.
    for (const name of ["New version", "Save version", "Check"])
      assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0, name);
    // The sessions on the version shown, each with its workspace.
    await pane.getByRole("tab", { name: "Sessions", exact: true }).click();
    await page.waitForURL(/\/agents\/analyst-box\?version=2&view=sessions$/u);
    await pane.getByRole("link", { name: SESSION, exact: true }).waitFor();
    await pane.locator("tbody tr", { hasText: SESSION }).getByRole("link", { name: AGENT, exact: true }).waitFor();
    await pane.getByRole("button", { name: "Close agent" }).click();
    await page.waitForURL((url) => url.pathname.endsWith("/agents") && url.search === "");
    // The manifests list and a manifest's page before open the agents.
    await page.goto(base + "/agent-manifests");
    await page.waitForURL((url) => url.pathname.endsWith("/agents") && url.search === "");
    await page.goto(base + "/agent-manifests/analyst-box?version=2");
    await page.waitForURL(/\/agents\/analyst-box\?version=2$/u);
    await page.goto(base + "/tenant?tab=manifests&selected=analyst-box");
    await page.waitForURL(/\/agents\/analyst-box$/u);
    await page.goto(base + "/agent-manifests/missing");
    await page.getByText(/Agent manifest not found/u).first().waitFor();
  });
});

test("a version saved from a folder is marked, and its Source view lists its files, what changed since the version before, and opens one", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(`${base}/agents`);
    const row = page.locator("tbody tr", { hasText: "analyst-box" });
    await row.getByText("from folder", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await page.locator("tbody tr", { hasText: "pod-box" }).getByText("from folder").count(), 0);
    await row.getByRole("button", { name: "analyst-box", exact: true }).click();
    const pane = page.getByRole("complementary", { name: "analyst-box" });
    await pane.getByRole("tab", { name: "Source", exact: true }).click();
    await page.waitForURL(/\/agents\/analyst-box\?view=source$/u);
    const files = pane.getByRole("list", { name: "Files of analyst-box v3" });
    await pane.getByText("1 changed, 1 added and 1 removed since v2", { exact: true }).waitFor();
    await files.getByRole("button", { name: /^AGENT\.md, changed, /u }).waitFor();
    await files.getByRole("button", { name: /^skills\/sql\/SKILL\.md, added, /u }).waitFor();
    await files.getByText("README.md", { exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path === "/v1/agents/analyst-box/versions/3/source"));
    assert.ok(requests.some((r) => r.path === "/v1/agents/analyst-box/source/diff?from=2&to=3"));
    // A text file opens beside it; a binary one says so.
    await files.getByRole("button", { name: /^AGENT\.md,/u }).click();
    const panel = page.getByRole("dialog", { name: "AGENT.md" });
    await panel.getByText("Analyse the data.", { exact: false }).waitFor();
    await page.keyboard.press("Escape");
    await files.getByRole("button", { name: /^files\/logo\.png,/u }).click();
    await page.getByRole("dialog", { name: "files/logo.png" }).getByText(/^Not a text file \(4 B\)/u).waitFor();
    await page.keyboard.press("Escape");
    // A version saved as JSON has no source: nothing is read for it.
    await pane.getByRole("button", { name: "Filter by version" }).click();
    await page.getByRole("menuitemradio", { name: "v1" }).click();
    await page.waitForURL(/\/agents\/analyst-box\?version=1&view=source$/u);
    await pane.getByText(/^v1 was saved as JSON, so it has no source folder/u).waitFor();
    assert.equal(requests.filter((r) => r.path.includes("/versions/1/source")).length, 0);
  });
});

test("Upload folder hashes a picked folder, uploads the files the Runtime lacks, shows the plan and saves it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-upload-"));
  const folder = join(dir, "uploaded");
  const AGENT_MD = "---\nname: uploaded\ndescription: Uploaded from Studio.\n---\nWork.\n";
  for (const [path, text] of [
    ["AGENT.md", AGENT_MD],
    ["README.md", "# Uploaded\n"],
    [".git/HEAD", "ref: refs/heads/main\n"],
    ["node_modules/x/index.js", "x\n"],
  ] as const) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  try {
    await withStudio(
      async (page, base, requests) => {
        await page.goto(`${base}/agents`);
        await page.getByRole("button", { name: "Upload folder…" }).waitFor();
        await page.getByLabel("Agent folder").setInputFiles(folder);
        const panel = page.getByRole("dialog", { name: "Upload uploaded" });
        await panel.getByText("Saves uploaded v1, a new manifest", { exact: true }).waitFor();
        await panel.getByText(/^uploaded\/ · 2 files · .* · 2 uploaded$/u).waitFor();
        await panel.getByText('+ description  "Uploaded from Studio."', { exact: false }).waitFor();
        await panel.getByText(/^README\.md\s*Kept with the source; not part of the agent$/u).waitFor();
        // Each file by its hash: checked, and uploaded since the Runtime lacks it; .git and node_modules stay home.
        const files = requests.filter((r) => r.path.startsWith("/v1/files/")).map((r) => `${r.method} ${r.path}`);
        assert.deepEqual(files, [
          `HEAD /v1/files/sha256:${sha(AGENT_MD)}`,
          `PUT /v1/files/sha256:${sha(AGENT_MD)}`,
          `HEAD /v1/files/sha256:${sha("# Uploaded\n")}`,
          `PUT /v1/files/sha256:${sha("# Uploaded\n")}`,
        ]);
        const plan = requests.find((r) => r.method === "PUT" && r.path === "/v1/agents/uploaded?dryRun=true");
        assert.deepEqual((plan?.body as { entries: unknown[] }).entries, [
          { path: "AGENT.md", size: AGENT_MD.length, sha256: sha(AGENT_MD) },
          { path: "README.md", size: 11, sha256: sha("# Uploaded\n") },
        ]);
        await panel.getByRole("button", { name: "Save v1" }).click();
        // Saved as the plan was made: over no version yet; the agent opens on its source.
        await page.waitForURL(/\/agents\/uploaded\?version=1&view=source$/u);
        const save = requests.find((r) => r.method === "PUT" && r.path === "/v1/agents/uploaded");
        assert.equal(save?.ifMatch, "0");
        assert.equal(await page.getByRole("dialog", { name: "Upload uploaded" }).count(), 0);
      },
      false,
      true,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a workspace is made from an agent version or the list, opens its first session, has its metadata and owner edited, stops being kept, and is deleted with its sessions", async () => {
  await withStudio(
    async (page, base, requests) => {
      // What a request sent, without the request id the client adds.
      const sent = (method: string, path: string) => {
        const found = requests.filter((r) => r.method === method && r.path === path).at(-1);
        assert.ok(found, `${method} ${path}: ${JSON.stringify(requests.map((r) => `${r.method} ${r.path}`))}`);
        const { requestId: _, ...rest } = found.body as Record<string, unknown>;
        return rest;
      };
      const opened = () => {
        const id = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!);
        return sent("PUT", `/v1/sessions/${encodeURIComponent(id)}`);
      };
      // From an agent beside the list: its first session runs the version shown.
      await page.goto(base + "/agents/analyst-box?version=2");
      await page.getByRole("button", { name: "analyst-box actions" }).click();
      await page.getByRole("menuitem", { name: "New workspace from v2…" }).click();
      const pinned = page.getByRole("dialog", { name: "New workspace" });
      await pinned.getByRole("combobox", { name: "Version" }).locator("option", { hasText: "v2" }).first().waitFor({ state: "attached" });
      assert.equal(await pinned.getByRole("combobox", { name: "Version" }).inputValue(), "2");
      await pinned.getByRole("textbox", { name: "ID", exact: true }).fill("data/one");
      await pinned.getByRole("button", { name: "Create workspace" }).click();
      await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/u);
      assert.deepEqual(sent("PUT", "/v1/workspaces/data%2Fone"), { owner: "local-developer" });
      await waitFor(() => requests.some((r) => r.method === "PUT" && r.path.startsWith("/v1/sessions/")));
      assert.deepEqual(
        { agent: opened().agent, workspace: opened().workspace },
        { agent: "analyst-box@2", workspace: "data/one" },
      );

      // From the list: on the agent's latest version, with metadata and no owner guard.
      await page.goto(base + "/workspaces");
      await page.getByRole("button", { name: "New workspace" }).click();
      const sheet = page.getByRole("dialog", { name: "New workspace" });
      await sheet.getByRole("combobox", { name: "Agent" }).selectOption("analyst-box");
      await sheet.getByRole("textbox", { name: "ID", exact: true }).fill("users/alice/web");
      await sheet.getByRole("textbox", { name: "Owner (optional)" }).fill("");
      await sheet.getByRole("textbox", { name: "Metadata" }).fill("project=web");
      await sheet.getByRole("button", { name: "Create workspace" }).click();
      await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/u);
      assert.deepEqual(sent("PUT", "/v1/workspaces/users%2Falice%2Fweb"), { metadata: { project: "web" } });
      await waitFor(() => requests.filter((r) => r.method === "PUT" && r.path.startsWith("/v1/sessions/")).length === 2);
      assert.deepEqual(
        { agent: opened().agent, workspace: opened().workspace },
        { agent: "analyst-box", workspace: "users/alice/web" },
      );

      // Its metadata and owner guard: a PATCH, which moves nothing else.
      await page.goto(base + `/workspaces/${encoded}`);
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Edit metadata and owner…" }).click();
      const edit = page.getByRole("dialog", { name: `Edit ${AGENT}` });
      await edit.getByRole("textbox", { name: "Metadata" }).fill("project=build\nteam=a");
      await edit.getByRole("button", { name: "Save metadata and owner" }).click();
      await edit.waitFor({ state: "hidden" });
      assert.deepEqual(sent("PATCH", `/v1/workspaces/${encoded}`), { metadata: { project: "build", team: "a" }, owner: null });

      // Not kept: it goes, with its sessions, once unused for the Tenant's retention.
      let confirmation = "";
      page.once("dialog", (dialog) => {
        confirmation = dialog.message();
        void dialog.accept();
      });
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Stop keeping it…" }).click();
      await page.getByText(`${AGENT} is no longer kept.`, { exact: true }).waitFor();
      assert.match(confirmation, /and its 2 sessions with their history/u);
      assert.deepEqual(sent("PATCH", `/v1/workspaces/${encoded}`), { keep: false });

      // Deleting it deletes every session in it: the confirmation says how many.
      page.once("dialog", (dialog) => {
        confirmation = dialog.message();
        void dialog.accept();
      });
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Delete workspace…" }).click();
      await page.waitForURL((url) => url.pathname.endsWith("/workspaces"));
      assert.match(confirmation, /, and its 2 sessions with their history\? This cannot be undone\./u);
      assert.ok(requests.some((r) => r.method === "DELETE" && r.path === `/v1/workspaces/${encoded}`));
    },
    false,
    true,
  );
});

test("old Agent, Environment, Credentials and vault links open the workspace's page or list", async () => {
  await withStudio(async (page, base) => {
    await page.goto(base + `/environments/${encoded}?tab=events`);
    await page.waitForURL(/\/workspaces\/team%2Fbuild\?tab=events$/u);
    // The tabs it had before read as the ones that hold them now.
    await page.getByRole("tab", { name: "Activity", exact: true, selected: true }).waitFor();
    await page.goto(base + `/environments?selected=${encoded}&tab=disk`);
    await page.waitForURL(/\/workspaces\/team%2Fbuild\?tab=disk$/u);
    await page.getByRole("tab", { name: "Disk", exact: true, selected: true }).waitFor();
    await page.goto(base + `/vault?environment=${encoded}`);
    await page.waitForURL(/\/workspaces\/team%2Fbuild\?tab=vault$/u);
    // A workspace lived at /agents before agents did.
    await page.goto(base + `/agents/${encoded}?tab=overview`);
    await page.waitForURL(/\/workspaces\/team%2Fbuild\?tab=overview$/u);
    await page.getByRole("tab", { name: "Sessions", exact: true, selected: true }).waitFor();
    for (const tab of ["triggers", "memory", "manifest"]) {
      await page.goto(base + `/agents/${encoded}?tab=${tab}`);
      await page.waitForURL(new RegExp(`/workspaces/team%2Fbuild\\?tab=${tab}$`, "u"));
      await page.getByRole("tab", { name: "Sessions", exact: true, selected: true }).waitFor();
    }
    await page.goto(base + `/agents/${encoded}/sessions/${SESSION}`);
    await page.waitForURL(new RegExp(`/sessions/${SESSION}$`, "u"));
    await page.goto(base + "/agents?state=input_required");
    await page.waitForURL(/\/workspaces\?state=input_required$/u);
    await page.goto(base + "/environments?manifest=analyst-box");
    await page.waitForURL(/\/workspaces\?manifest=analyst-box$/u);
    await page.goto(base + "/settings/credentials");
    await page.waitForURL((url) => url.pathname.endsWith("/workspaces"));
    // The server answers 400 for an undecodable path: only in-app navigation reaches one.
    await page.evaluate((url) => {
      history.pushState(null, "", url);
      dispatchEvent(new PopStateEvent("popstate"));
    }, new URL(base).pathname + "/workspaces/%E0");
    await page.getByRole("heading", { name: "Workspace not found" }).waitFor();
  });
});

test("a workspace's Vault sets a declared slot's value and nothing else, also through an old Credentials link", async () => {
  await withStudio(
    async (page, base, requests) => {
      await page.goto(base + `/settings/credentials?environment=${encoded}`);
      await page.waitForURL(/\/workspaces\/team%2Fbuild\?tab=vault$/u);
      await page.getByRole("tab", { name: "Vault", exact: true, selected: true }).waitFor();
      await page.getByRole("cell", { name: "github", exact: true }).waitFor();
      await page.getByRole("button", { name: "Actions for github" }).click();
      await page.getByRole("menuitem", { name: "Set value" }).click();
      const panel = page.getByRole("dialog", { name: "github" });
      // Its type and where it goes are the agent's: the value is all it asks for.
      await panel.getByLabel("Token").fill("ghp_secret_value");
      assert.equal(await panel.locator("input").count(), 1);
      await panel.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByText("Saved github.", { exact: false }).waitFor();
      const written = requests.find((r) => r.method === "PUT" && r.path === `/v1/workspaces/${encoded}/secrets/github`);
      assert.ok(written, JSON.stringify(requests.map((r) => `${r.method} ${r.path}`)));
      const { requestId: _id, ...body } = written.body as Record<string, unknown>;
      assert.deepEqual(body, { value: "ghp_secret_value" });
      assert.equal(requests.some((r) => r.path.startsWith("/v1/tenant/vaults")), false);
    },
    false,
    true,
  );
});

test("a workspace's Disk tab keeps, browses, restores and deletes disk versions", async () => {
  await withStudio(
    async (page, base, requests) => {
      await page.goto(base + `/workspaces/${encoded}?tab=disk`);
      await page.getByRole("cell", { name: "v2 latest" }).waitFor();
      await page.getByRole("cell", { name: "v1", exact: true }).waitFor();
      await page.getByRole("button", { name: "Disk actions" }).click();
      await page.getByRole("menuitem", { name: "Snapshot now" }).click();
      await page.getByText("Kept version 3: 12 entries", { exact: false }).waitFor();
      assert.ok(requests.some((r) => r.method === "POST" && r.path === `/v1/workspaces/${encoded}/snapshot`));

      // A version's files, through the folder artifact the workspace owns.
      await page.getByRole("button", { name: "Actions for version 1" }).click();
      await page.getByRole("menuitem", { name: "Browse" }).click();
      await page.waitForURL(/diskArtifact=a-disk&diskVersion=1/u);
      await page.getByRole("button", { name: /nested\/a \+b.html/u }).click();
      await page.getByText("Report version 1", { exact: false }).waitFor();
      assert.ok(requests.some((r) => r.path.startsWith("/v1/artifacts/a-disk/versions/1/")));

      let confirmation = "";
      page.once("dialog", (dialog) => {
        confirmation = dialog.message();
        void dialog.accept();
      });
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Actions for version 1" }).click();
      await page.getByRole("menuitem", { name: "Restore…" }).click();
      await page.getByText("Restored version 1.", { exact: true }).waitFor();
      // Restoring changes the disk of every session in it.
      assert.match(confirmation, /2 sessions run on it/u);
      const restore = requests.find((r) => r.path === `/v1/workspaces/${encoded}/restore`);
      assert.equal((restore?.body as { version: number }).version, 1);

      page.once("dialog", (dialog) => void dialog.accept());
      await page.getByRole("button", { name: "Actions for version 1" }).click();
      await page.getByRole("menuitem", { name: "Delete…" }).click();
      await page.getByText("Deleted version 1.", { exact: true }).waitFor();
      assert.ok(requests.some((r) => r.method === "DELETE" && r.path === `/v1/workspaces/${encoded}/versions/1`));
    },
    false,
    true,
  );
});

test("a pod's setup commands and input files are its agent's Runtime section, and its workspace's Files tab lists the input files", async () => {
  await withStudio(async (page, base) => {
    await page.goto(base + "/agents/pod-box");
    const pane = page.getByRole("complementary", { name: "pod-box" });
    const setup = pane.getByRole("region", { name: "Setup" });
    await setup.getByText(`${INPUT_ARTIFACT} v1 → /workspace/data`, { exact: true }).waitFor();
    await setup.getByText("pip install -r requirements.txt", { exact: true }).waitFor();
    await setup.getByText("in /workspace/app · timeout 10m", { exact: true }).click();
    await setup.getByText('"cwd": "/workspace/app"', { exact: false }).waitFor();
    // An agent version without a sandbox has neither.
    await page.goto(base + "/agents/analyst-box");
    await page.getByRole("complementary", { name: "analyst-box" }).getByRole("region", { name: "Compute" }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Setup" }).getByText("→", { exact: false }).count(), 0);
    // The pod workspace a session made for itself: not kept, and its sandbox copies the input file in.
    await page.goto(base + `/workspaces/${encodeURIComponent(POD)}`);
    await page.getByText("not kept: deleted if unused by 2027-01-10", { exact: true }).waitFor();
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    const input = page.locator("tbody tr", { hasText: "/workspace/data" });
    await input.getByText("Input file", { exact: true }).waitFor();
    await input.getByText("v1", { exact: true }).waitFor();
  });
});

test("the Tenant's artifacts are one paged table, filtered by kind, session and labels, each with its owner", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base);
    // The sidebar holds agents, sessions and workspaces; the table opens by its address.
    await sidebarOf(page).getByRole("link", { name: /^Agents/u }).waitFor();
    assert.equal(await page.getByRole("link", { name: "Artifacts", exact: true }).count(), 0);
    await page.goto(base + "/artifacts");
    await page.getByRole("button", { name: "requirements.txt", exact: true }).waitFor();
    await page.getByRole("button", { name: "disk", exact: true }).waitFor();
    await page.getByRole("button", { name: "Load more artifacts" }).click();
    await page.getByRole("button", { name: "report.html", exact: true }).waitFor();
    assert.deepEqual(
      requests.filter((r) => r.path.startsWith("/v1/artifacts?")).map((r) => r.path),
      ["/v1/artifacts?limit=50", "/v1/artifacts?limit=50&cursor=artifacts2"],
    );
    // Owners: the Tenant's own file, a workspace's disk, a session's outputs.
    const row = (name: string) => page.getByRole("row").filter({ hasText: name });
    await row("requirements.txt").getByText("Tenant", { exact: true }).waitFor();
    await row("disk").getByRole("link", { name: `${AGENT} · disk` }).waitFor();
    await row("report.html").getByRole("link", { name: SESSION, exact: true }).waitFor();

    await page.getByRole("combobox", { name: "Kind" }).selectOption("folder");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.waitForURL(/kind=folder/);
    await page.getByRole("button", { name: "requirements.txt", exact: true }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "outputs", exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path === "/v1/artifacts?limit=50&kind=folder"));

    await page.getByRole("combobox", { name: "Kind" }).selectOption("");
    await page.getByRole("textbox", { name: "Artifact labels" }).fill("purpose=input");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.waitForURL(/label=purpose%3Dinput/);
    await page.getByRole("button", { name: "outputs", exact: true }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "requirements.txt", exact: true }).click();
    await page.getByRole("heading", { name: "requirements.txt", exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path === "/v1/artifacts?limit=50&label=purpose%3Dinput"));

    // A workspace's disk opens on its Disk tab.
    await page.getByRole("textbox", { name: "Artifact labels" }).fill("");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await row("disk").getByRole("link", { name: `${AGENT} · disk` }).click();
    await page.waitForURL(/\/workspaces\/team%2Fbuild\?tab=disk$/);
    await page.getByRole("tab", { name: "Disk", exact: true, selected: true }).waitFor();
  });
});

test("artifacts pin versions, escape HTML, browse folder files and diff, and stream native downloads; a Host without pages looks up a session's", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base + "/artifacts");
    await page
      .getByRole("heading", { name: "Open an artifact" })
      .waitFor();
    await page
      .getByRole("textbox", { name: "Session ID", exact: true })
      .fill(SESSION);
    await page.getByRole("button", { name: "View session artifacts" }).click();
    await page
      .getByRole("button", { name: "report.html", exact: true })
      .click();
    await page.getByText("Report version 2", { exact: true }).waitFor();
    await page
      .getByRole("combobox", { name: "Artifact version" })
      .selectOption("1");
    await page.locator("pre", { hasText: "window.previewExecuted" }).waitFor();
    assert.equal(
      await page.evaluate(
        () => (window as unknown as Record<string, unknown>).previewExecuted,
      ),
      undefined,
    );
    assert.equal(
      await page.locator("h1", { hasText: "Report version 1" }).count(),
      0,
    );
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download", exact: true }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "report.html");
    assert.equal(await download.failure(), null);
    assert.ok(
      requests.some(
        (r) =>
          r.method === "POST" &&
          JSON.stringify(r.body) === '{"version":1,"expiresIn":60}',
      ),
    );
    await page.getByRole("button", { name: "outputs", exact: true }).click();
    await page.getByRole("button", { name: /nested\/a \+b.html/ }).click();
    await page.getByText("Report version 2", { exact: true }).waitFor();
    assert.ok(
      requests.some(
        (r) =>
          r.path.endsWith("/versions/2/files/nested%2Fa%20%2Bb.html") &&
          r.range === "bytes=0-262144",
      ),
    );
    await page.getByRole("tab", { name: "Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Added", exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path.endsWith("/versions/2/diff?from=1")));
    await page.goBack();
    await page.getByRole("tab", { name: "Preview", exact: true }).waitFor();
    await page.goto(base + "/artifacts?selected=a-report&version=bogus");
    await page
      .getByText("Invalid artifact version.", { exact: true })
      .waitFor();
    await page.goto(base + "/artifacts?selected=a-report&version=99");
    await page
      .getByText("This artifact has no such version.", { exact: false })
      .waitFor();
    await page.goto(base + "/artifacts?selected=deleted&version=1");
    await page
      .getByRole("alert")
      .filter({ hasText: "Artifact not found" })
      .waitFor();
  }, false, false, { artifactReads: false });
});

test("an exact-version event opens the session artifact inspector, including through a session-only URL", async () => {
  await withStudio(async (page, base) => {
    await page.goto(
      base +
        `/sessions/${SESSION}?inspector=artifacts&artifact=a-report&artifactVersion=1`,
    );
    await page.locator("pre", { hasText: "Report version 1" }).waitFor();
    assert.ok(page.url().includes("artifactVersion=1"));
    await page.getByRole("tab", { name: "Events", exact: true }).click();
    await page
      .getByRole("button", { name: "report.html · v1", exact: true })
      .first()
      .click();
    await page
      .getByRole("tab", { name: "Files", exact: true, selected: true })
      .waitFor();
    await page.locator("pre", { hasText: "Report version 1" }).waitFor();
  });
});

test("mobile details use a sheet; stale selections cannot overwrite the current artifact", async () => {
  await withStudio(async (page, base) => {
    await page.goto(base + "/artifacts?selected=a-slow&version=1");
    await page.getByRole("dialog", { name: "Artifact details" }).waitFor();
    await page.evaluate((url) => {
      history.pushState(null, "", url);
      dispatchEvent(new PopStateEvent("popstate"));
    }, base + "/artifacts?selected=a-report&version=2");
    await page.getByText("Report version 2", { exact: true }).waitFor();
    assert.equal(
      await page.getByText("Stale report", { exact: true }).count(),
      0,
    );
    await page.getByRole("button", { name: "Close resource details" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
  }, true);
});

test("an embedded artifact inspector navigates and downloads without a Studio bearer in the URL", async () => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const reserve = createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  reserve.close();
  await once(reserve, "close");
  const origin = `http://127.0.0.1:${port}`;
  const runtime = await resourceRuntime();
  const studio = await startStudioServer({
    runtimeUrl: runtime.url,
    adminKey: "e".repeat(64),
    port: 0,
    webRoot: fileURLToPath(new URL("../dist/web", import.meta.url)),
    frameAncestors: [origin],
    log: () => {},
  });
  const app = createServer(async (_req, res) => {
    const minted = await fetch(studio.url + "/_studio/login-tokens", {
      method: "POST",
      headers: {
        authorization: `Bearer ${"e".repeat(64)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ tenant: TENANT, subject: "resource-reader" }),
    });
    const { token } = (await minted.json()) as { token: string };
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><title>Resource embed fixture</title><iframe style="width:1200px;height:900px" src="${studio.url}/tenants/${TENANT}/artifacts?sessionId=${SESSION}&selected=a-report&version=1&embed=1"></iframe><script>
      const frame=document.querySelector('iframe');
      window.addEventListener('message', e=>{ if(e.source===frame.contentWindow && e.origin===${JSON.stringify(studio.url)} && e.data.kind==='ready') frame.contentWindow.postMessage({type:'nylorun.studio',protocol:1,kind:'init',token:${JSON.stringify(token)}},${JSON.stringify(studio.url)}); });
    </script>`);
  });
  app.listen(port, "127.0.0.1");
  await once(app, "listening");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      acceptDownloads: true,
    });
    page.setDefaultTimeout(10000);
    await page.goto(origin);
    const frame = page.frameLocator("iframe");
    await frame.locator("pre", { hasText: "Report version 1" }).waitFor();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      frame.getByRole("button", { name: "Download", exact: true }).click(),
    ]);
    assert.equal(await download.failure(), null);
    assert.match(
      download.url(),
      /\/_studio\/tenants\/[^/]+\/runtime\/v1\/artifact-links\/v1$/,
    );
    await frame.getByRole("tab", { name: "Versions", exact: true }).click();
    await frame.getByRole("button", { name: "Version 2", exact: true }).click();
    await frame.getByText("Report version 2", { exact: true }).waitFor();
    assert.ok(
      runtime.requests.some((r) => r.path.endsWith("/artifact-links/v1")),
    );
  } finally {
    await browser.close();
    app.closeAllConnections();
    app.close();
    await studio.close();
    runtime.close();
  }
});

test("the Tenant's page: its header, then status, compute, tool policy, limits, usage, keys and audit, each one table", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base + "/settings");
    await page.waitForURL(/\/tenant$/u);
    await page.getByRole("heading", { name: "Resource fixture", level: 1 }).waitFor();
    await page.getByText("Open", { exact: true }).waitFor();
    await page.getByText(TENANT, { exact: true }).first().waitFor();
    await page.getByText("No model set", { exact: true }).first().waitFor();
    await page.getByText("Sandbox pod, process", { exact: true }).waitFor();
    await page.getByText("3 workspaces · 1 session", { exact: true }).waitFor();
    // One row of tabs, in the order a turn meets them; it opens on the status.
    assert.deepEqual(await page.getByRole("tablist", { name: "Tenant tabs" }).getByRole("tab").allTextContents(), [
      "Status",
      "Models",
      "Compute",
      "Tool policy",
      "Limits",
      "Usage",
      "Traffic",
      "Keys",
      "Audit",
    ]);
    await page.getByRole("tab", { name: "Status", selected: true }).waitFor();
    await page.getByText("All 4 checks pass", { exact: true }).waitFor();
    const harness = page.locator("tbody tr", { hasText: "Harness" });
    await harness.getByText("1 connected · workspace on", { exact: true }).waitFor();
    // A row links to the tab that configures it.
    await page.locator("tbody tr", { hasText: "Sandbox" }).getByRole("link", { name: "Compute" }).click();
    await page.waitForURL(/\/tenant\?tab=compute$/u);
    await page.getByRole("region", { name: "Backends found" }).getByText("Not enabled", { exact: true }).waitFor();
    const environments = page.getByRole("region", { name: "Environments" });
    await environments.getByText("4 CPUs · 8 GiB memory", { exact: true }).waitFor();
    await environments.getByText("pypi.org, github.com", { exact: true }).waitFor();
    // The image a pod runs when its agent names none.
    await page.getByText("ghcr.io/nylorun/sandbox:0.29", { exact: true }).waitFor();
    await page.getByRole("region", { name: "Storage" }).getByText("12 MiB used", { exact: true }).waitFor();

    await page.getByRole("tab", { name: "Tool policy" }).click();
    const rule = page.locator("tbody tr", { hasText: "github · delete_repository" });
    await rule.getByText("Deny", { exact: true }).waitFor();
    await rule.getByText("Repositories are deleted by people", { exact: true }).waitFor();
    await page.getByText(/the strictest rule that matches decides/u).waitFor();

    await page.getByRole("tab", { name: "Limits" }).click();
    const attempts = page.locator("tbody tr", { hasText: "modelAttempts" });
    await attempts.getByRole("cell", { name: "5", exact: true }).waitFor();
    await attempts.getByRole("cell", { name: "3", exact: true }).waitFor();
    await page.getByRole("button", { name: "Filter by value" }).click();
    await page.getByRole("menuitemradio", { name: "Changed from default" }).click();
    await page.getByText(/^1 of \d+ limits$/u).waitFor();

    await page.getByRole("tab", { name: "Usage" }).click();
    const today = page.locator("tbody tr", { hasText: "Today" });
    await today.getByRole("cell", { name: "$2.00", exact: true }).waitFor();
    await today.getByRole("cell", { name: "40 K", exact: true }).waitFor();
    const budget = page.locator("tbody tr", { hasText: "The Tenant" });
    await budget.getByText("$60.00 · 24%", { exact: true }).waitFor();

    await page.getByRole("tab", { name: "Keys" }).click();
    await page.locator("tbody tr", { hasText: "web-app" }).getByText("application", { exact: true }).waitFor();
    await page.locator("tbody tr", { hasText: "sk_current" }).getByText("Current", { exact: true }).waitFor();
    // Keys are read-only here.
    for (const name of ["New key", "Rotate…"])
      assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0, name);

    // The audit: newest first, who did it and what, a page at a time, filtered by type.
    await page.getByRole("tab", { name: "Audit" }).click();
    const used = page.locator("tbody tr", { hasText: "credential.used" });
    await used.getByText("Runtime", { exact: true }).waitFor();
    await used.getByText("Used credential c1 for s1 at https://api.githubcopilot.com/mcp/: approved", { exact: true }).waitFor();
    await page.locator("tbody tr", { hasText: "policy.changed" }).getByText("Set the tool policy: 1 rule", { exact: true }).waitFor();
    assert.equal(await page.locator("tbody tr", { hasText: "key.created" }).count(), 0);
    await page.getByRole("button", { name: "Load more", exact: true }).click();
    await page.locator("tbody tr", { hasText: "key.created" }).getByText("Created application key web-app", { exact: true }).waitFor();
    await page.getByText("Signed in to Studio on this machine", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Load more", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Filter by type" }).click();
    await page.getByRole("menuitemradio", { name: "Studio sign-ins" }).click();
    await page.getByText("1 event", { exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path.startsWith("/v1/tenant/audit?") && r.path.includes("types=studio.signed_in")));
    for (const path of ["/v1/tenant", "/v1/tenant/sandbox", "/v1/tenant/tool-policy", "/v1/tenant/limits", "/v1/tenant/budgets", "/v1/tenant/keys", "/v1/tenant/signing-keys"])
      assert.ok(requests.some((r) => r.path === path), path);
    // Settings are on the Tenant's page; the sidebar keeps agents, sessions and workspaces.
    assert.equal(await sidebarOf(page).getByRole("link", { name: /^(?:Manifests|Models)/u }).count(), 0);
  });
});

test("the Tenant's tool policy, limits, budgets and compute are edited in a panel, and its ⋯ menu resets it", async () => {
  await withStudio(
    async (page, base, requests) => {
      // What the last PUT to `path` sent, without the request id the client adds.
      const put = (path: string) => {
        const body = requests.filter((r) => r.method === "PUT" && r.path === path).at(-1)?.body as
          | Record<string, unknown>
          | undefined;
        if (!body) return undefined;
        const { requestId: _, ...rest } = body;
        return rest;
      };
      await page.goto(base + "/tenant?tab=policy");
      await page.getByRole("button", { name: "Add rule" }).click();
      const rule = page.getByRole("dialog", { name: "New rule" });
      await rule.getByRole("radio", { name: "Ask" }).click();
      await rule.getByLabel("Tool").fill("pay_invoice");
      await rule.getByLabel("Manifest").fill("analyst-box");
      await rule.getByLabel("When").fill('{"amount": {"gt": 100}}');
      await rule.getByLabel("Reason").fill("Payments need a person");
      await rule.getByRole("button", { name: "Save rule" }).click();
      await page.locator("tbody tr", { hasText: "pay_invoice" }).getByText("amount > 100", { exact: true }).waitFor();
      assert.deepEqual(put("/v1/tenant/tool-policy"), {
        rules: [
          { effect: "deny", server: "github", tool: "delete_repository", reason: "Repositories are deleted by people" },
          { effect: "ask", tool: "pay_invoice", agent: "analyst-box", when: { amount: { gt: 100 } }, reason: "Payments need a person" },
        ],
      });

      await page.getByRole("tab", { name: "Limits" }).click();
      await page.locator("tbody tr", { hasText: "memoryBytes" }).click();
      const limit = page.getByRole("dialog", { name: "memoryBytes" });
      await limit.getByLabel("Value").fill("200 KiB");
      await limit.getByRole("button", { name: "Save" }).click();
      await limit.waitFor({ state: "detached" });
      assert.deepEqual(put("/v1/tenant/limits"), { limits: { modelAttempts: 5, memoryBytes: 204800 } });
      await page.getByRole("button", { name: "Actions for modelAttempts" }).click();
      await page.getByRole("menuitem", { name: "Reset to default" }).click();
      await page.locator("tbody tr", { hasText: "modelAttempts" }).getByRole("cell", { name: "3", exact: true }).first().waitFor();
      assert.deepEqual(put("/v1/tenant/limits"), { limits: { memoryBytes: 204800 } });

      await page.getByRole("tab", { name: "Usage" }).click();
      await page.getByRole("button", { name: "Add budget" }).click();
      const budget = page.getByRole("dialog", { name: "New budget" });
      await budget.getByLabel("Applies to").selectOption("manifest");
      await budget.getByLabel("Manifest").fill("analyst-box");
      await budget.getByLabel("Period").selectOption("day");
      await budget.getByLabel("Limit in tokens").fill("2000000");
      await budget.getByRole("button", { name: "Save budget" }).click();
      await page.locator("tbody tr", { hasText: "Manifest analyst-box" }).getByText("2 M tokens", { exact: true }).waitFor();
      assert.deepEqual(put("/v1/tenant/budgets"), {
        budgets: [
          { scope: "tenant", period: "month", limitUsd: 250 },
          { scope: "manifest", id: "analyst-box", period: "day", limitTokens: 2000000 },
        ],
      });

      await page.getByRole("tab", { name: "Compute" }).click();
      await page.getByRole("button", { name: "Edit compute settings…" }).click();
      const compute = page.getByRole("dialog", { name: "Compute settings" });
      await compute.getByLabel("Idle").fill("30m");
      await compute.getByLabel("Most memory").fill("16GiB");
      await compute.getByRole("button", { name: "Save" }).click();
      await page.getByRole("region", { name: "Environments" }).getByText("Stops after 30m without a turn", { exact: true }).waitFor();
      // The stored settings with the two changed fields: the placement set through the API
      // stays, and no default becomes an override (#588).
      assert.deepEqual(put("/v1/tenant/sandbox"), {
        limits: {
          network: ["pypi.org", "github.com"],
          resources: { memory: "16384MiB" },
          idle: "30m",
        },
        placement: { nylorun: { hosts: ["sandbox"] } },
      });
      // Only what changed is saved: the storage limits stay as they were.
      assert.equal(put("/v1/tenant/artifacts"), undefined);

      let confirmation = "";
      page.once("dialog", (dialog) => {
        confirmation = dialog.message();
        void dialog.accept();
      });
      await page.getByRole("button", { name: "Tenant actions" }).click();
      await page.getByRole("menuitem", { name: "Reset sessions…" }).click();
      await page.getByText("Every session was deleted.", { exact: true }).waitFor();
      assert.match(confirmation, /Every session is deleted/u);
      const reset = requests.find((r) => r.method === "POST" && r.path === "/v1/tenant/reset");
      const { requestId: _, ...sent } = reset?.body as Record<string, unknown>;
      assert.deepEqual(sent, { scope: "sessions", activeWork: "drain" });
    },
    false,
    true,
  );
});
