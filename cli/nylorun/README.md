# nylorun

Write an AI agent as a folder of files, check it, and run it on your own computer. No Docker, no
installation, no account.

You need Node 24, a model provider's key, and a Mac with an Apple chip (macOS 14 or later) or Linux
with KVM.

```sh
npx nylorun@beta init hello
echo 'ANTHROPIC_API_KEY=...' > .env
npx nylorun@beta run hello "Write a haiku to haiku.txt" --model anthropic/claude-sonnet-5-5
```

| Command | Does |
| --- | --- |
| `nylorun init <path>` | Writes an agent folder. `--example` adds an MCP server |
| `nylorun check [<dir>...]` | Compiles agent folders and prints every problem by file and line. `--fix`, `--explain`, `--json` |
| `nylorun run <dir> "<message>"` | Runs the agent once. Its commands run in a small virtual machine, never on your computer |
| `nylorun serve [<dir>]` | Runs a project's agents behind an HTTP API on `127.0.0.1` |
| `nylorun migrate folder <dir> --to <format>` | Moves a folder to a later format |

`nylorun <command> --help` lists each one's options.

- [Run on this computer](https://github.com/nylorun/agents/blob/main/docs/run/local.md): keys,
  approvals, the HTTP API and settings
- [Write an agent](https://github.com/nylorun/agents/blob/main/docs/build/README.md)
- [Moving from earlier releases](https://github.com/nylorun/agents/blob/main/docs/upgrading/migration.md)
  if you used `nylorun up`, `apply` or `studio`
