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
  SANDBOX,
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
        "resource browsing never mutates a session, sandbox or artifact",
      );
    assert.equal(
      runtime.requests.filter((r) => r.path === "/v1/files").length,
      0,
      "never fetch an unbounded tenant artifact list",
    );
  } finally {
    await browser.close();
    await studio.close();
    runtime.close();
  }
}

/** A session's Agent tab, Sandbox view. */
const sandboxView = `/sessions/${SESSION}?inspector=agent&view=sandbox`;
const sidebarOf = (page: Page) => page.locator("[data-sidebar=sidebar]");

/** Waits until `check` holds, as Playwright waits for the page. */
async function waitFor(check: () => boolean, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out waiting for the Runtime request");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test("the sidebar has Sessions then Agents; the sessions list filters by metadata, and old workspace links open it", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base);
    await page.waitForURL((url) => url.pathname.endsWith("/sessions") && url.search === "");
    // Sessions first, then Agents; no Workspaces item.
    const sidebar = sidebarOf(page);
    await sidebar.getByRole("link", { name: /^Agents/u }).waitFor();
    assert.deepEqual(
      (await sidebar.locator("[data-sidebar=content] [data-sidebar=menu-button]").allTextContents()).map((text) => text.replace(/\(\d+\)\d*$/u, "")),
      ["New session", "Sessions", "Agents"],
    );
    assert.equal(await sidebar.getByRole("link", { name: /^Workspaces/u }).count(), 0);
    const rows = page.getByRole("main").locator("tbody tr");
    for (const id of [SESSION, ASKING, POD]) await rows.filter({ hasText: id }).waitFor();
    await rows.filter({ hasText: SESSION }).getByText("project=build", { exact: true }).waitFor();
    assert.equal(requests.some((r) => r.path.startsWith("/v1/workspaces")), false);
    // The metadata the sessions carry, to filter on.
    const filter = page.getByRole("button", { name: "Filter by metadata" });
    await filter.click();
    assert.deepEqual(await page.getByRole("menuitemradio").allTextContents(), ["Any", "project=build", "team=data"]);
    await page.getByRole("menuitemradio", { name: "team=data" }).click();
    await page.waitForURL(/\/sessions\?metadata=team(%3D|=)data$/u);
    await rows.filter({ hasText: ASKING }).waitFor();
    await rows.filter({ hasText: SESSION }).waitFor({ state: "detached" });
    // A key=value typed, then Enter.
    await filter.click();
    await page.getByRole("textbox", { name: "Find a metadata entry" }).fill("project=build");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/sessions\?metadata=project(%3D|=)build$/u);
    await rows.filter({ hasText: SESSION }).waitFor();
    await rows.filter({ hasText: ASKING }).waitFor({ state: "detached" });
    // Any again.
    await filter.click();
    await page.getByRole("menuitemradio", { name: "Any", exact: true }).click();
    await page.waitForURL((url) => url.pathname.endsWith("/sessions") && url.search === "");
    // The workspaces' pages from before open the sessions.
    for (const path of ["/workspaces", "/workspaces/team%2Fbuild?tab=vault", "/sessions?workspace=team%2Fbuild"]) {
      await page.goto(base + path);
      await page.waitForURL((url) => url.pathname.endsWith("/sessions") && url.search === "");
    }
  });
});

test("a session's Agent tab, Sandbox view: its state, keep, version, coverage, disk and the subagent on it, with its actions", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base + sandboxView);
    await page.getByRole("tab", { name: "Agent", exact: true, selected: true }).waitFor();
    await page.getByRole("tab", { name: "Sandbox", exact: true, selected: true }).waitFor();
    assert.deepEqual(
      await page.getByRole("tablist", { name: "Sandbox tabs" }).getByRole("tab").allTextContents(),
      ["Overview", "Files", "Disk", "Activity", "Secrets"],
    );
    await page.getByText("kept", { exact: true }).waitFor();
    await page.getByText("analyst-box v2", { exact: true }).waitFor();
    const pointed = page.getByRole("link", { name: "analyst-box@2", exact: true });
    assert.equal(await pointed.getAttribute("href"), `${new URL(base).pathname}/agents/analyst-box?version=2`);
    // The coverage its tools get from the session's secrets.
    await page.getByText("MCP server github", { exact: true }).waitFor();
    await page.getByText("Covered", { exact: true }).waitFor();
    const coverage = requests.find((r) => r.path === "/v1/tenant/credential-coverage");
    const { requestId: _id, ...checked } = coverage?.body as Record<string, unknown>;
    assert.deepEqual(checked, { agent: "analyst-box@2", session: SESSION });
    // Its disk, and the subagent's session on it.
    await page.getByText("v2", { exact: true }).first().waitFor();
    await page.getByRole("link", { name: "s-other", exact: true }).waitFor();
    await page.getByText("running a turn", { exact: false }).waitFor();
    // A kept pod: stop keeping it, stop its compute, reset its disk.
    await page.getByRole("button", { name: "Sandbox actions" }).click();
    for (const name of ["Stop keeping it…", "Stop compute", "Reset disk…"])
      await page.getByRole("menuitem", { name, exact: true }).waitFor();
    await page.keyboard.press("Escape");
    // Its activity, read again by Refresh.
    await page.getByRole("tab", { name: "Activity", exact: true }).click();
    await page.getByRole("cell", { name: "sandbox.created" }).waitFor();
    await page.getByRole("button", { name: "Sandbox actions" }).locator("xpath=..").getByRole("button", { name: "Refresh", exact: true }).click();
    await page.getByRole("cell", { name: "sandbox.attached" }).waitFor();
    const events = requests.filter((r) => r.path.startsWith(`/v1/sessions/${SESSION}/sandbox/events`)).map((r) => r.path);
    assert.ok(events.includes(`/v1/sessions/${SESSION}/sandbox/events?from=0`), events.join(", "));
    // Its files: every session's on it.
    await page.getByRole("tablist", { name: "Sandbox tabs" }).getByRole("tab", { name: "Files", exact: true }).click();
    await page.getByRole("cell", { name: "report.html", exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path.startsWith(`/v1/files?sessionId=${SESSION}`)));
    // A session with no pod has no disk, nothing to stop or reset.
    await page.goto(base + `/sessions/${ASKING}?inspector=agent&view=sandbox`);
    await page.getByRole("tab", { name: "Secrets", exact: true }).waitFor();
    assert.equal(await page.getByRole("tab", { name: "Disk", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Sandbox actions" }).click();
    await page.getByRole("menuitem", { name: "Stop keeping it…" }).waitFor();
    for (const name of ["Stop compute", "Reset disk…"])
      assert.equal(await page.getByRole("menuitem", { name, exact: true }).count(), 0, name);
    await page.keyboard.press("Escape");
    // The views a session had before open it too.
    for (const query of ["inspector=agent&view=workspace", "inspector=environment", "inspector=manifest&view=deployed"]) {
      await page.goto(base + `/sessions/${SESSION}?${query}`);
      await page.getByRole("tab", { name: "Sandbox", exact: true, selected: true }).waitFor();
    }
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

test("agents are one table; a row opens the agent beside it as a readable spec, on any version, with its sessions", async () => {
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
    // Another version.
    await pane.getByRole("button", { name: "Filter by version" }).click();
    await page.getByRole("menuitemradio", { name: "v2" }).click();
    await page.waitForURL(/\/agents\/analyst-box\?version=2$/u);
    await pane.getByText(/^v2 of 3 · from folder · saved /u).waitFor();
    assert.ok(requests.some((r) => r.path === "/v1/agents/analyst-box/versions/2"));
    await pane.getByRole("button", { name: "analyst-box actions" }).click();
    await page.getByRole("menuitem", { name: "New session on v2…" }).waitFor();
    assert.equal(await page.getByRole("menuitem", { name: /workspace/iu }).count(), 0);
    await page.keyboard.press("Escape");
    // Nothing edits an agent here.
    for (const name of ["New version", "Save version", "Check"])
      assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0, name);
    // The sessions on the version shown, each with its metadata.
    await pane.getByRole("tab", { name: "Sessions", exact: true }).click();
    await page.waitForURL(/\/agents\/analyst-box\?version=2&view=sessions$/u);
    await pane.getByRole("link", { name: SESSION, exact: true }).waitFor();
    await pane.locator("tbody tr", { hasText: SESSION }).getByText("project=build", { exact: true }).waitFor();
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
    await page.getByText(/No agent has this name/u).first().waitFor();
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
        const files = requests.filter((r) => r.path.startsWith("/v1/definition-files/")).map((r) => `${r.method} ${r.path}`);
        assert.deepEqual(files, [
          `HEAD /v1/definition-files/sha256:${sha(AGENT_MD)}`,
          `PUT /v1/definition-files/sha256:${sha(AGENT_MD)}`,
          `HEAD /v1/definition-files/sha256:${sha("# Uploaded\n")}`,
          `PUT /v1/definition-files/sha256:${sha("# Uploaded\n")}`,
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

test("a session's sandbox is kept, then not, from its ⋯; its Secrets tab sets a declared slot's value and nothing else", async () => {
  await withStudio(
    async (page, base, requests) => {
      await page.goto(base + sandboxView);
      page.once("dialog", (dialog) => void dialog.accept());
      await page.getByRole("button", { name: "Sandbox actions" }).click();
      await page.getByRole("menuitem", { name: "Stop keeping it…" }).click();
      await page.getByText(`Session ${SESSION} is no longer kept.`, { exact: true }).waitFor();
      const patched = requests.find((r) => r.method === "PATCH" && r.path === `/v1/sessions/${SESSION}`);
      assert.equal((patched?.body as { keep?: boolean }).keep, false);
      // Its secrets: the slots its agent version declares, and whether each holds a value.
      await page.getByRole("tab", { name: "Secrets", exact: true }).click();
      const slot = page.locator("tbody tr", { hasText: "github" });
      await slot.getByText("MCP server github", { exact: true }).waitFor();
      await slot.getByText("Set", { exact: false }).waitFor();
      await page.getByRole("button", { name: "Actions for github" }).click();
      await page.getByRole("menuitem", { name: "Set value" }).click();
      const panel = page.getByRole("dialog", { name: "github" });
      // Its type and where it goes are the agent's: the value is all it asks for.
      await panel.getByLabel("Token").fill("ghp_secret_value");
      assert.equal(await panel.locator("input").count(), 1);
      await panel.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByText("Saved github.", { exact: false }).waitFor();
      const written = requests.find((r) => r.method === "PUT" && r.path === `/v1/sessions/${SESSION}/secrets/github`);
      assert.ok(written, JSON.stringify(requests.map((r) => `${r.method} ${r.path}`)));
      const { requestId: _id, ...body } = written.body as Record<string, unknown>;
      assert.deepEqual(body, { value: "ghp_secret_value" });
      assert.equal(requests.some((r) => r.path.startsWith("/v1/tenant/vaults")), false);
    },
    false,
    true,
  );
});

test("a sandbox's Disk tab keeps, browses, restores and deletes disk versions", async () => {
  await withStudio(
    async (page, base, requests) => {
      await page.goto(base + sandboxView);
      await page.getByRole("tab", { name: "Disk", exact: true }).click();
      await page.getByRole("cell", { name: "v2 latest" }).waitFor();
      await page.getByRole("cell", { name: "v1", exact: true }).waitFor();
      await page.getByRole("button", { name: "Disk actions" }).click();
      await page.getByRole("menuitem", { name: "Snapshot now" }).click();
      await page.getByText("Kept version 3: 12 entries", { exact: false }).waitFor();
      assert.ok(requests.some((r) => r.method === "POST" && r.path === `/v1/sessions/${SESSION}/sandbox/snapshot`));

      // A version's files, through the folder artifact the sandbox owns.
      await page.getByRole("button", { name: "Actions for version 1" }).click();
      await page.getByRole("menuitem", { name: "Browse" }).click();
      await page.waitForURL(/diskArtifact=a-disk&diskVersion=1/u);
      await page.getByRole("button", { name: /nested\/a \+b.html/u }).click();
      await page.getByText("Report version 1", { exact: false }).waitFor();
      assert.ok(requests.some((r) => r.path.startsWith("/v1/files/a-disk/versions/1/")));

      let confirmation = "";
      page.once("dialog", (dialog) => {
        confirmation = dialog.message();
        void dialog.accept();
      });
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Actions for version 1" }).click();
      await page.getByRole("menuitem", { name: "Restore…" }).click();
      await page.getByText("Restored version 1.", { exact: true }).waitFor();
      // Restoring changes the disk of the subagent's session on it too.
      assert.match(confirmation, /1 subagent or flow session runs on it too/u);
      const restore = requests.find((r) => r.path === `/v1/sessions/${SESSION}/sandbox/restore`);
      assert.equal((restore?.body as { version: number }).version, 1);

      page.once("dialog", (dialog) => void dialog.accept());
      await page.getByRole("button", { name: "Actions for version 1" }).click();
      await page.getByRole("menuitem", { name: "Delete…" }).click();
      await page.getByText("Deleted version 1.", { exact: true }).waitFor();
      assert.ok(requests.some((r) => r.method === "DELETE" && r.path === `/v1/sessions/${SESSION}/sandbox/versions/1`));
    },
    false,
    true,
  );
});

test("a pod's setup commands and input files are its agent's Runtime section, and its sandbox's Files tab lists the input files", async () => {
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
    // A session not kept: its sandbox copies the input file in.
    await page.goto(base + `/sessions/${POD}?inspector=agent&view=sandbox`);
    await page.getByText(/2027-01-10|not kept/u).first().waitFor();
    await page.getByRole("tablist", { name: "Sandbox tabs" }).getByRole("tab", { name: "Files", exact: true }).click();
    const input = page.locator("tbody tr", { hasText: "/workspace/data" });
    await input.getByText("Input file", { exact: true }).waitFor();
    await input.getByText("v1", { exact: true }).waitFor();
  });
});

test("the Tenant's artifacts are one paged table, filtered by kind, session and labels, each with its owner", async () => {
  await withStudio(async (page, base, requests) => {
    await page.goto(base);
    // The sidebar holds sessions and agents; the table opens by its address.
    await sidebarOf(page).getByRole("link", { name: /^Agents/u }).waitFor();
    assert.equal(await page.getByRole("link", { name: "Artifacts", exact: true }).count(), 0);
    await page.goto(base + "/artifacts");
    await page.getByRole("button", { name: "requirements.txt", exact: true }).waitFor();
    await page.getByRole("button", { name: "disk", exact: true }).waitFor();
    await page.getByRole("button", { name: "Load more artifacts" }).click();
    await page.getByRole("button", { name: "report.html", exact: true }).waitFor();
    assert.deepEqual(
      requests.filter((r) => r.path.startsWith("/v1/files?")).map((r) => r.path),
      ["/v1/files?limit=50", "/v1/files?limit=50&cursor=artifacts2"],
    );
    // Owners: the Tenant's own file, a sandbox's disk, a session's outputs.
    const row = (name: string) => page.getByRole("row").filter({ hasText: name });
    await row("requirements.txt").getByText("Tenant", { exact: true }).waitFor();
    await row("disk").getByText(`${SANDBOX} · disk`, { exact: true }).waitFor();
    await row("report.html").getByRole("link", { name: SESSION, exact: true }).waitFor();

    await page.getByRole("combobox", { name: "Kind" }).selectOption("folder");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.waitForURL(/kind=folder/);
    await page.getByRole("button", { name: "requirements.txt", exact: true }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "outputs", exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path === "/v1/files?limit=50&kind=folder"));

    await page.getByRole("combobox", { name: "Kind" }).selectOption("");
    await page.getByRole("textbox", { name: "Artifact labels" }).fill("purpose=input");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.waitForURL(/label=purpose%3Dinput/);
    await page.getByRole("button", { name: "outputs", exact: true }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "requirements.txt", exact: true }).click();
    await page.getByRole("heading", { name: "requirements.txt", exact: true }).waitFor();
    assert.ok(requests.some((r) => r.path === "/v1/files?limit=50&label=purpose%3Dinput"));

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
    // A file version is the Runtime's record, not the agent's.
    await page.getByRole("radio", { name: "All", exact: true }).click();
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
      /\/_studio\/tenants\/[^/]+\/runtime\/v1\/file-links\/v1$/,
    );
    await frame.getByRole("tab", { name: "Versions", exact: true }).click();
    await frame.getByRole("button", { name: "Version 2", exact: true }).click();
    await frame.getByText("Report version 2", { exact: true }).waitFor();
    assert.ok(
      runtime.requests.some((r) => r.path.endsWith("/file-links/v1")),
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
    await page.getByText("3 sandboxes · 1 session", { exact: true }).waitFor();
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
    await harness.getByText("1 connected · sandbox files on", { exact: true }).waitFor();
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
    // Settings are on the Tenant's page; the sidebar keeps sessions and agents.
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
      assert.equal(put("/v1/tenant/files"), undefined);

      let confirmation = "";
      page.once("dialog", (dialog) => {
        confirmation = dialog.message();
        void dialog.accept();
      });
      await page.getByRole("button", { name: "Tenant actions" }).click();
      await page.getByRole("menuitem", { name: "Reset sessions…" }).click();
      await page.getByText("Every session was deleted, with its sandbox.", { exact: true }).waitFor();
      assert.match(confirmation, /Every session is deleted/u);
      const reset = requests.find((r) => r.method === "POST" && r.path === "/v1/tenant/reset");
      const { requestId: _, ...sent } = reset?.body as Record<string, unknown>;
      assert.deepEqual(sent, { scope: "sessions", activeWork: "drain" });
    },
    false,
    true,
  );
});
