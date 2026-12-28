<div align="center">

# Nylorun

## Fast, autonomous agents.

Write an agent as a folder of files. Every session gets its own computer.<br>
On your laptop, it is ready in about a second. When you need more, scale in the cloud.

[![CI](https://github.com/nylorun/agents/actions/workflows/ci.yml/badge.svg)](https://github.com/nylorun/agents/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/nylorun/beta?label=nylorun&color=0b0b0b)](https://www.npmjs.com/package/nylorun)
[![License](https://img.shields.io/badge/license-Apache--2.0-0b0b0b)](./LICENSE)

[Quickstart](#quickstart) ·
[Docs](./docs/README.md) ·
[Write an agent](./docs/build/README.md) ·
[Discussions](https://github.com/nylorun/agents/discussions)

<img src="./docs/assets/how-it-works.svg" width="880" alt="Give every agent a computer, on your laptop or in the cloud. An agent is AGENT.md, skills and MCP. Four work at once, each on a computer of its own, and finish their work.">

</div>

Agents need a shell to do real work, and you should not have to give them yours. Nylorun gives each run
a small Linux machine of its own, on your computer. The agent sees that machine and the one folder you
share, and its commands see a placeholder in place of each key.

## Quickstart

You need Node.js 24, a model provider's key, and a Mac with an Apple chip or Linux with KVM. There is no
Docker to install and no account to make.

Run this in a repository of yours:

```sh
npx nylorun@beta init reviewer --description "Finds the riskiest code in a repository"
export ANTHROPIC_API_KEY=...
npx nylorun@beta run reviewer "Which file here most needs a test? Say why." \
  --workspace . --model anthropic/claude-sonnet-5-5
```

The first run downloads about 260 MB, once. `--workspace .` shares this folder with the agent, which can
change the files in it; leave it out and the agent gets a new, empty one.

No key? Point `NYLORUN_MODEL_URL` at any OpenAI-compatible server, such as a model on your own computer,
and use `--model custom/<model>`.

## Write an agent

An agent needs one file, `AGENT.md`:

<!-- doc-test: folder reviewer AGENT.md -->
```md
---
name: reviewer
description: "Finds the riskiest code in a repository."
model: anthropic/claude-sonnet-5-5
---
You review code. Read before you judge, and run the tests if there are any.
Name the file and line for everything you report, worst first. Change nothing.
```

Add only the parts it needs:

```text
reviewer/
├── AGENT.md            who it is and how it works
├── environment.json    its computer: image, network, setup, keys by name
├── mcp.json            MCP servers whose tools it calls
├── skills/             procedures it loads when it needs them
├── agents/             subagents it hands work to
├── plugins/            Agent Plugins, as their authors published them
└── tool-policy.json    which tool calls run, ask first or never run
```

`npx nylorun@beta check reviewer` finds mistakes by file and line.
[Write an agent](./docs/build/README.md) covers each part.

## Why Nylorun

- **Isolated by default.** Every session runs in its own virtual machine, which reaches the sites you
  list and nothing else.
- **Your keys stay out of reach.** Keys come from `.env`. The agent's commands see a placeholder, and
  the real key is added only to requests to the hosts you name.
- **Runs that survive.** Every step is saved before the next, so `nylorun serve` picks a session up
  from its last step after a crash.
- **Files, not code.** Review a change to an agent as you review any other change.
  [TypeScript](./docs/build/agent.md) works too.
- **Open formats.** Tools are MCP servers, and skills are `SKILL.md` files.

**A good fit** when you want an agent that runs commands, unattended, without trusting it with your
computer. **Not a fit** when you want a chat assistant, need Windows or an Intel Mac, or want a hosted
service. For the last one there is [Nylorun Managed Agents](https://docs.nylorun.com), which runs on
the same harness.

## Go further

| You want to | Use |
| --- | --- |
| Call an agent from your own program | [`nylorun serve`](./docs/run/local.md#an-http-api), an HTTP API on `127.0.0.1` |
| Decide which tool calls need a person | [Approvals](./docs/run/local.md#approvals) |
| Measure an agent on tasks | [`nylorun-harbor`](./integrations/harbor/README.md) |
| Build a Runtime of your own | [The harness host contract](./harness/HOST_CONTRACT.md) |

## Status

Nylorun is in beta, and formats and APIs change before 1.0.
[Moving from earlier releases](./docs/upgrading/migration.md) says what to change when they do.

## Contributing

Questions and ideas go in [Discussions](https://github.com/nylorun/agents/discussions), bugs in
[Issues](https://github.com/nylorun/agents/issues). [CONTRIBUTING.md](./CONTRIBUTING.md) gets the
repository running on your machine. Report a vulnerability [privately](./.github/SECURITY.md).

[Apache-2.0](./LICENSE)
