# Run on this computer

Run an agent folder on your own computer, with no Docker, no installation and no account.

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

Each session gets a small virtual machine, started from the `image` its
[`environment.json`](../build/agent-manifests.md#environmentjson) names, or
`ghcr.io/nylorun/computer-core:1` (a shell, Git, Python and Node) without one. The commands the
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

Under `nylorun serve`, a person answers a waiting call. `nylorun run` has nobody to ask, so it refuses
a call that matches an `ask` rule, or runs it with `--allow-destructive`. A server Runtime doesn't read
`tool-policy.json`: its rules are the Tenant's.

## An HTTP API

`nylorun serve` runs every agent of a project folder (the folder itself, or those in `agents/`)
behind an API on `127.0.0.1`. It prints one JSON line when it is ready:

```json
{ "ready": true, "port": 49210, "key": "..." }
```

Every request carries the key as `Authorization: Bearer <key>`. Set `NYLORUN_SERVE_KEY` to choose it.

| Request | What it does |
| --- | --- |
| `GET /v1/agents` | The project's agents with their `rules` and `version`, or what is wrong with each. `?folder=<path>` asks about one folder |
| `POST /v1/sessions` | Starts a session: `agent` or `folder`, `message`, and optionally `model`, `workspace`, `ports`, `repositories` |
| `GET /v1/sessions`, `GET /v1/sessions/{id}` | Sessions, with their `status` (`running`, `waiting`, `idle`, `failed`), `repositories`, open approvals (`asks`) and last `answer` |
| `GET /v1/sessions/{id}/events` | Every event, then each new one, as server-sent events. `?after=<n>` starts later |
| `POST /v1/sessions/{id}/messages` | Sends `message`; one sent during a turn joins it at its next step |
| `POST /v1/sessions/{id}/answers` | Answers a waiting rule: `id` (its `effectId`) and `approved`. With `always`, an approved tool also runs from now on, by a rule added to the agent's `tool-policy.json`; not for a call that a rule asks about |
| `POST /v1/sessions/{id}/cancel` | Stops the turn |
| `GET /v1/sessions/{id}/files/{file}` | A file the agent shared, by its `artifactId` |
| `DELETE /v1/sessions/{id}` | Deletes the session, its computer and its own workspace |
| `GET /v1/computers/images` | Cached computer images (`images`) and background prefetch states (`prefetches`) |
| `POST /v1/computers/prefetch` | Downloads `{ image }` into the local cache if missing (`200` when cached, `202` when downloading) |
| `DELETE /v1/computers/images` | Removes cached computer images that are not in use and prunes unused layers |

`environment.json` and `POST /v1/sessions` both accept optional `repositories` (up to 10
`{ type: "git_repository", url, ref?, path? }` entries). When network access is `limited`,
repository hosts are allowed automatically, and `GITHUB_TOKEN` is forwarded to `github.com` when
present.

An agent's `version` changes with anything it runs: its instructions, plugins, skills, schemas or computer.
A session has the version it began with.

Sessions are kept in `~/.nylorun/local`. A session whose turn was open when the process stopped goes
on from its last saved step. A tool call it was in the middle of is reported to the model as
interrupted, not run again.

## Evaluate an agent

[`nylorun-harbor`](../../integrations/harbor/README.md) runs an agent folder on
[Harbor](https://www.harborframework.com) tasks, with its commands in each task's container.

## Settings

`~/.nylorun/settings.json` changes a default:

| Setting | Default | What it is |
| --- | --- | --- |
| `defaultImage` | `ghcr.io/nylorun/computer-core:1` | The image of an agent that names none |
| `cpus`, `memory` | `2`, `2GiB` | The size of a computer that names none |
| `startTimeoutMs` | 30 minutes | How long starting a computer may take, its image download included |
| `setupTimeoutMs` | 10 minutes | How long `setup` may take |
| `idleStopMs` | 15 minutes | When an unused computer stops. Its disk stays, and the next turn starts it again |
| `maxRuns` | `8` | Turns that run at once |
| `fileBytes` | 100 MiB | The largest file a session keeps |

## What it leaves out

Accounts, key storage, publishing versions, memory, triggers,
programmatic tool calling, and the A2A, MCP and webhook channels
are a server Runtime's. An agent that needs one is refused with its name.
