import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { Agent, checkFolder, packFolder, previewTurn } from "../src/index.js";

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "nylorun-preview-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

describe("previewTurn", () => {
  it("shows what a folder's agent reads and may call, offline", async () => {
    const dir = folder({
      "AGENT.md":
        "---\nname: helper\ndescription: Helps.\nformat: agent-folder/2\nmemory: {}\nengine:\n  sandbox: [bash]\n  outputs: true\n---\nHelp the person.\n",
      "runtime.json": '{ "kind": "pod" }\n',
    });
    const { manifest } = await checkFolder(await packFolder(dir));
    const preview = previewTurn(manifest!);
    // The file tools are always on (protocol 22); engine.outputs is read and ignored.
    expect(preview.tools.map((tool) => tool.name)).toEqual(["bash", "share_file", "read_result", "memory"]);
    expect(preview.system.split("\n\n")[0]).toBe("Help the person.");
    expect(preview.system).not.toContain("/workspace/outputs");
    expect(preview.system).not.toContain("save_artifact");
    expect(preview.blocks.map((block) => `${block.name}@${block.version}`)).toEqual([
      "sandbox@1",
      "artifacts_save@2",
      "artifacts_read@2",
      "memory@1",
    ]);
    expect(preview.pinned).toEqual([expect.stringContaining("<memory-index>")]);
  });

  it("shows the triggers tool and its block for a root agent that declares engine.triggers", async () => {
    const dir = folder({
      "AGENT.md": "---\nname: helper\ndescription: Helps.\nformat: agent-folder/2\nengine:\n  triggers: true\n---\nHelp the person.\n",
    });
    const { manifest } = await checkFolder(await packFolder(dir));
    const preview = previewTurn(manifest!);
    expect(preview.tools.map((tool) => tool.name)).toEqual(["share_file", "read_result", "read_input", "triggers"]);
    expect(preview.blocks.map((block) => `${block.name}@${block.version}`)).toEqual([
      "artifacts_save@2",
      "artifacts_read@2",
      "triggers@1",
    ]);
    expect(previewTurn(manifest!, { triggers: false }).tools.map((tool) => tool.name)).toEqual([
      "share_file",
      "read_result",
      "read_input",
    ]);
  });

  it("previews an SDK-built agent with every default, with the session's facts it is given", () => {
    const { manifest } = Agent({ id: "bot" }).instructions("Be brief.").build();
    expect(previewTurn(manifest).tools.map((tool) => tool.name)).toEqual(["share_file", "read_result", "read_input"]);
    const sandboxed = previewTurn(manifest, { sandbox: true, selfWake: true });
    expect(sandboxed.tools.map((tool) => tool.name)).toEqual([
      "bash",
      "read",
      "write",
      "edit",
      "grep",
      "glob",
      "share_file",
      "read_result",
      "schedule_wake",
    ]);
    expect(sandboxed.system.startsWith("Be brief.\n\nYou have an isolated Linux sandbox")).toBe(true);
  });
});
