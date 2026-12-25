"""Nylorun as a Harbor agent: `nylorun run` on this machine, its commands in the task's container."""

import asyncio
import base64
import json
import os
import shlex
from importlib.metadata import version
from pathlib import Path, PurePosixPath

from harbor.agents.base import BaseAgent
from harbor.agents.capabilities import AgentCapabilities

from .trajectory import trajectory

# One line can carry a whole file.
LINE_BYTES = 256 * 2**20


class Nylorun(BaseAgent):
    """`agent` is an agent folder (default: a general one); `command` starts the CLI."""

    capabilities = AgentCapabilities(atif=True)

    def __init__(self, *args, agent: str | None = None, command: str = "nylorun", **kwargs):
        super().__init__(*args, **kwargs)
        self.folder = Path(agent).expanduser().resolve() if agent else Path(__file__).parent / "agent"
        self.command = shlex.split(command)
        if not (self.folder / "AGENT.md").is_file():
            raise ValueError(f"{self.folder} is not an agent folder: it has no AGENT.md")

    @staticmethod
    def name() -> str:
        return "nylorun"

    def version(self) -> str:
        return version("nylorun-harbor")

    async def setup(self, environment) -> None:
        if self.mcp_servers or self.skills_dir:
            raise ValueError("This task brings MCP servers or skills: add them to the agent folder instead")

    async def run(self, instruction, environment, context) -> None:
        workspace = (await environment.exec("pwd")).stdout.strip()
        model = ["--model", self.model_name] if self.model_name else []
        errors = self.logs_dir / "nylorun.err"
        events = []
        with errors.open("wb") as err, (self.logs_dir / "events.jsonl").open("w") as record:
            process = await asyncio.create_subprocess_exec(
                *self.command, "run", str(self.folder), instruction, *model, "--computer", "stdio", "--workspace", workspace,
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=err,
                env={**os.environ, **self._extra_env}, limit=LINE_BYTES,
            )

            async def reply_to(call):
                try:
                    reply = await self.answer(environment, call)
                except Exception as error:
                    reply = {"error": str(error) or type(error).__name__}
                process.stdin.write((json.dumps({"call": call["call"], **reply}) + "\n").encode())

            try:
                async with asyncio.TaskGroup() as calls:
                    async for line in process.stdout:
                        message = json.loads(line)
                        if "call" in message:
                            calls.create_task(reply_to(message))
                        else:
                            record.write(line.decode())
                            events.append(message["event"])
                if await process.wait():
                    raise RuntimeError(errors.read_text()[-2000:] or "nylorun stopped and did not say why")
            finally:
                if process.returncode is None:
                    process.terminate()
                    await process.wait()
                self.report(events, instruction, context)
        # Where a task's tests can grade what the agent said, beside what it did.
        answer = self.logs_dir / "answer.txt"
        await environment.upload_file(answer, str(self.environment_logs_dir / answer.name))

    async def answer(self, environment, call) -> dict:
        if call["op"] == "exec":
            seconds = max(1, round(call["timeoutMs"] / 1000))
            try:
                done = await environment.exec(call["command"], cwd=call["cwd"], env=call["env"] or None, timeout_sec=seconds)
            except RuntimeError as error:
                # How Harbor's environments say that a command took too long.
                if "timed out" not in str(error):
                    raise
                return {"exitCode": 137, "timedOut": True}
            return {"exitCode": done.return_code, "stdout": done.stdout or "", "stderr": done.stderr or ""}
        path, local = call["path"], self.logs_dir / f"file-{call['call']}"
        try:
            if call["op"] == "read":
                if (await environment.exec(f"test -f {shlex.quote(path)}")).return_code:
                    return {"missing": True}
                await environment.download_file(path, local)
                return {"base64": base64.b64encode(local.read_bytes()).decode()}
            local.write_bytes(base64.b64decode(call["base64"]))
            await environment.exec(f"mkdir -p {shlex.quote(str(PurePosixPath(path).parent))}")
            await environment.upload_file(local, path)
            return {}
        finally:
            local.unlink(missing_ok=True)

    def report(self, events, instruction, context) -> None:
        if not events:
            return
        steps = trajectory(events, instruction, self.model_name, self.version(), str(self.context_id) if self.context_id else None)
        (self.logs_dir / "answer.txt").write_text(steps.steps[-1].message)
        (self.logs_dir / "trajectory.json").write_text(json.dumps(steps.to_json_dict(), indent=2))
        total = steps.final_metrics
        context.n_input_tokens = total.total_prompt_tokens
        context.n_cache_tokens = total.total_cached_tokens
        context.n_output_tokens = total.total_completion_tokens
        context.cost_usd = total.total_cost_usd
