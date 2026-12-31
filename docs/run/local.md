# Run an agent folder once

Run an agent folder on your own computer, with no Docker, no installation and no account. To give your
own agent computers to work on, or to keep tasks and their runs, see
[Computers, tasks and runs](./tasks.md).

You need Node 24, a model provider's key, and a Mac with an Apple chip (macOS 14 or later) or Linux with KVM
(`/dev/kvm`).

```sh
npx nylorun@beta init hello
echo 'ANTHROPIC_API_KEY=...' > .env
npx nylorun@beta run hello "Write a haiku to haiku.txt" --model anthropic/claude-sonnet-5-5
```

The first run downloads what it needs once: the program that starts virtual machines (about
110 MB), the event log, and the agent's image. The agent runs on the same harness as on a
server Runtime, so the same folder behaves the same way there.

## The agent's computer

Each run gets a small virtual machine, started from the `image` its
[`environment.json`](../build/agent-manifests.md#environmentjson) names, or
`ghcr.io/nylorun/computer-core:1` (a shell, Git, Python and Node) without one. `base` is a short name for
that image, and `swe` for `ghcr.io/nylorun/computer-browser:1`, which adds a browser. The commands the
model runs see that machine, never yours:

- `/workspace` is a new, empty folder of your computer, or the one `--workspace` names. It is the
  only folder shared.
- It reaches the sites `environment.json` lists, and nothing else. `"access": "open"` is every
  public site, never your computer or your network.
- `--localhost 3000` lets the agent open port 3000 of your computer, as its own
  `http://localhost:3000`. The image needs Node for it.

When the machine can't start, the run stops and says why. It checks for virtual machine support before
it downloads anything for the machine. On Linux, your user must be able to open `/dev/kvm`:

```sh
sudo usermod -aG kvm $USER   # then sign out and in again
```

## Keys

Keys come from `.env`: the agent folder's, then the current folder's, and variables already set win
over both. Nothing is stored.

| Key | Used for |
| --- | --- |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` and other providers' own names | The model |
| `${NAME}` in a header of `mcp.json` | That MCP server |
| A name in `environment.json`'s `credentials` | The agent's commands. They see a placeholder, and the key is added to requests to its `hosts` |

`NYLORUN_MODEL` names the model when neither `AGENT.md` nor `--model` does. For a model on your
own computer or any OpenAI-compatible server, name it `custom/<model>` and set `NYLORUN_MODEL_URL`
(and `NYLORUN_MODEL_KEY` when it wants one).

## Approvals

MCP tool calls run autonomously by default, matching server Runtimes. Optional `tool-policy.json` in
the agent's folder overrides individual calls, tool by tool:

```json
{
  "rules": [
    { "effect": "ask", "server": "shop", "tool": "refund_*", "reason": "Refunds need a person" },
    { "effect": "deny", "server": "shop", "tool": "delete_*" },
    { "effect": "allow", "server": "notes", "tool": "remove_note" }
  ]
}
```

A rule names calls by `server` and `tool` (the tool's own name, where `*` matches anything), and may
test their input with `when`, such as `"when": { "amount": { "gt": 100 } }`. The strictest rule that
matches a call decides: `deny` never runs it, `ask` waits for a person and `allow` runs it. A session keeps the rules
its folder had when it began.

In the Nylorun app, a person answers a waiting call. `nylorun run` has nobody to ask, so it refuses
a call that matches an `ask` rule, or runs it with `--allow-destructive`. A server Runtime doesn't read
`tool-policy.json`: its rules are the Tenant's.

## Evaluate an agent

[`nylorun-harbor`](../../integrations/harbor/README.md) runs an agent folder on
[Harbor](https://www.harborframework.com) tasks, with its commands in each task's container.

## Settings

`~/.nylorun/settings.json` changes a default:

| Setting | Default | What it is |
| --- | --- | --- |
| `defaultImage` | `ghcr.io/nylorun/computer-core:1` | The image of an agent that names none |
| `cpus`, `memory` | `2`, `4GiB` | The size of a computer that names none |
| `computersAtOnce` | By memory: 3 with 16 GB | Computers that run at once. The others wait in a queue |
| `idleStopMs` | 1 minute | When an unused computer stops. Its files stay, and the next command starts it again |
| `agentIdleStopMs` | 10 minutes | The same for the computer of a run your own agent does, or of one it makes: it thinks between commands |
| `keepDays` | `7` | Days until the computer of an ended run is deleted. Its result, files and changes stay |
| `freeBytes` | 5 GiB | With less free space than this, new computers wait |
| `defaultModel` | | The model of an agent that names none |
| `startTimeoutMs` | 30 minutes | How long starting a computer may take, its image download included |
| `setupTimeoutMs` | 10 minutes | How long `setup` may take |
| `maxRuns` | `8` | Turns of Nylorun's own agent that run at once |
| `fileBytes` | 100 MiB | The largest file a run keeps |

## What it leaves out

Accounts, key storage, publishing versions, memory, triggers,
programmatic tool calling, and the A2A, MCP and webhook channels
are a server Runtime's. An agent that needs one is refused with its name.
