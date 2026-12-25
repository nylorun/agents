<div align="center">

# Nylorun

**The open-source engine for AI agents.**<br>
Write an agent as a folder of files. Run it on your own computer.

[![CI](https://github.com/nylorun/agents/actions/workflows/ci.yml/badge.svg)](https://github.com/nylorun/agents/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/nylorun/beta?label=nylorun&color=0b0b0b)](https://www.npmjs.com/package/nylorun)
[![License](https://img.shields.io/badge/license-Apache--2.0-0b0b0b)](./LICENSE)
[![Discussions](https://img.shields.io/github/discussions/nylorun/agents?color=0b0b0b)](https://github.com/nylorun/agents/discussions)

[Docs](./docs/README.md) ·
[Quickstart](#quickstart) ·
[Write an agent](./docs/build/README.md)

</div>

> [!WARNING]
> **Beta.** Formats and APIs change before 1.0. Upgrade every Nylorun package together, and read
> [Moving from earlier releases](./docs/upgrading/migration.md) when a release removes something.

## Quickstart

You need Node.js 24, a model provider's key, and a Mac with an Apple chip or Linux with KVM. There is
no Docker to install and no account to make.

```sh
npx nylorun@beta init hello
echo 'ANTHROPIC_API_KEY=...' > .env
npx nylorun@beta run hello "Write a haiku to haiku.txt" --model anthropic/claude-sonnet-5-5
```

The agent's commands run in a small virtual machine, never on your computer. See
[Run on this computer](./docs/run/local.md).

## Why Nylorun

- **Agents are files.** Instructions, skills, MCP servers, subagents and the computer the agent needs
  sit in one folder. Review a change to it as you review code.
- **The same agent everywhere.** The harness that runs the folder on your computer is the one
  [Nylorun Managed Agents](https://docs.nylorun.com) runs in the cloud.
- **Runs that survive.** Every step is saved before the next. A session goes on from its last step
  after a crash.
- **Your keys stay yours.** Keys come from `.env`. The agent's commands see a placeholder, and nothing
  is stored.
- **You decide what needs you.** Rules in the folder say which tool calls run, which wait for a person
  and which never run.

## Define an agent

An agent folder needs one file, `AGENT.md`:

<!-- doc-test: folder hello AGENT.md -->
```md
---
name: hello
description: "Answers questions about orders."
---
You are hello. Answer briefly, and ask for the order id when you need it.
```

Beside it go the parts the agent uses:

| File | Holds |
| --- | --- |
| [`environment.json`](./docs/build/agent-manifests.md#environmentjson) | The computer it needs: image, network, setup, keys by name |
| [`mcp.json`](./docs/build/mcp.md) | The MCP servers whose tools it calls |
| [`skills/`](./docs/build/skills.md) | Procedures it loads when it needs them |
| [`agents/`](./docs/build/subagents.md) | Subagents it hands work to |
| [`plugins/`](./docs/build/plugins.md) | Agent Plugins, as their authors published them |
| [`tool-policy.json`](./docs/run/local.md#approvals) | Which tool calls run, wait for a person or are refused |

`npx nylorun@beta check hello` finds mistakes by file and line. The
[Agent builder](./docs/build/agent.md) writes the same agent in TypeScript.

## Do more with it

| You want to | Use |
| --- | --- |
| Call the agent from your own program | [`nylorun serve`](./docs/run/local.md#an-http-api), an HTTP API on `127.0.0.1` |
| Measure it on tasks | [`nylorun-harbor`](./integrations/harbor/README.md), which runs the folder on Harbor tasks |
| Build a Runtime of your own | [`@nylorun/harness`](./harness/HOST_CONTRACT.md) and [`@nylorun/runtime`](./runtime/shared) |
| Run agents for a team, in the cloud | [Nylorun Managed Agents](https://docs.nylorun.com) |

## Contributing

This is a TypeScript monorepo with one small Rust program.
[Packages](./docs/reference/packages.md) maps each folder to what it publishes. You need Node 24 and
npm 11:

```sh
git clone https://github.com/nylorun/agents.git && cd agents
npm run setup
npm run check -- --built
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) for checks and pull requests.

## Community

- [Discussions](https://github.com/nylorun/agents/discussions) for questions and ideas
- [Issues](https://github.com/nylorun/agents/issues) for bugs and feature requests
- [SECURITY.md](./.github/SECURITY.md) to report a vulnerability privately
- [Code of Conduct](./.github/CODE_OF_CONDUCT.md)

## License

[Apache-2.0](./LICENSE)
