"""The agent against a `nylorun` that plays one run, and an environment that is a folder here."""

import asyncio
import json
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from harbor.models.agent.context import AgentContext

from nylorun_harbor import Nylorun

NYLORUN = '''
import json, sys
args = sys.argv[1:]
workspace = args[args.index("--workspace") + 1]
def say(event): print(json.dumps({"seq": 0, "event": {"at": "2026-01-01T00:00:00Z", **event}}), flush=True)
def ask(call, **fields):
    print(json.dumps({"call": call, **fields}), flush=True)
    return json.loads(sys.stdin.readline())
def model(id, output, **more):
    say({"type": "effect.intent", "effectId": id, "kind": "model", **more})
    say({"type": "effect.outcome", "effectId": id, "outcome": {"value": {"output": output, "usage": {"inputTokens": 10, "cachedTokens": 5, "outputTokens": 2, "costUsd": 0.01}, "evidence": {"resolvedModel": "m"}}}})
say({"type": "session.created"})
if args[2] == "break": print("No key for the model", file=sys.stderr); sys.exit(1)
model("a", [{"type": "tool-call", "id": "c1", "name": "nylorun__bash", "args": {"command": "cat in.txt"}}])
assert ask(1, op="write", path=workspace + "/sub/in.txt", base64="aGk=") == {"call": 1}
done = ask(2, op="exec", command="cat sub/in.txt; exit 3", cwd=workspace, timeoutMs=5000, env={})
assert ask(3, op="exec", command="sleep 9", cwd=workspace, timeoutMs=1000, env={})["timedOut"]
assert ask(4, op="read", path=workspace + "/sub/in.txt")["base64"] == "aGk="
assert ask(5, op="read", path=workspace + "/none")["missing"]
say({"type": "effect.intent", "effectId": "t", "kind": "tool", "toolName": "bash"})
model("s", [{"type": "text", "text": "from a subagent"}], agent="helper")
say({"type": "effect.outcome", "effectId": "t", "outcome": {"value": {"kind": "completed", "output": {"exitCode": done["exitCode"], "stdout": done["stdout"]}}}})
model("b", [{"type": "text", "text": "It says hi"}])
'''


class Folder:
    """The part of Harbor's environment the agent uses."""

    def __init__(self, root: Path):
        self.root = root

    async def exec(self, command, cwd=None, env=None, timeout_sec=None):
        try:
            done = subprocess.run(["bash", "-c", command], cwd=cwd or self.root, env=env, timeout=timeout_sec, capture_output=True, text=True)
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"Command timed out after {timeout_sec} seconds")
        return SimpleNamespace(return_code=done.returncode, stdout=done.stdout, stderr=done.stderr)

    async def upload_file(self, source, target):
        shutil.copy(source, target)

    async def download_file(self, source, target):
        shutil.copy(source, target)


def agent(tmp_path, **options):
    (tmp_path / "nylorun.py").write_text(NYLORUN)
    for name in ("logs", "inside", "work"):
        (tmp_path / name).mkdir()
    return Nylorun(tmp_path / "logs", "custom/m", command=f"{sys.executable} {tmp_path / 'nylorun.py'}", environment_logs_dir=tmp_path / "inside", **options)


def test_a_run(tmp_path):
    context = AgentContext()
    asyncio.run(agent(tmp_path).run("Read it", Folder(tmp_path / "work"), context))
    steps = json.loads((tmp_path / "logs/trajectory.json").read_text())["steps"]
    assert [step["source"] for step in steps] == ["user", "agent", "agent"]
    result = steps[1]["observation"]["results"][0]
    assert result["source_call_id"] == "c1" and json.loads(result["content"]) == {"exitCode": 3, "stdout": "hi"}
    assert (context.n_input_tokens, context.n_cache_tokens, context.n_output_tokens) == (45, 15, 6)
    assert (tmp_path / "inside/answer.txt").read_text() == "It says hi"
    assert not list((tmp_path / "logs").glob("file-*"))


def test_a_failed_run_says_why(tmp_path):
    with pytest.raises(RuntimeError, match="No key for the model"):
        asyncio.run(agent(tmp_path).run("break", Folder(tmp_path / "work"), AgentContext()))


def test_an_agent_that_is_no_folder(tmp_path):
    with pytest.raises(ValueError, match="AGENT.md"):
        agent(tmp_path, agent=str(tmp_path))
