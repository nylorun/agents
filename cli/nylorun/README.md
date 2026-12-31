# nylorun

Give an agent a computer of its own for each task, on your own computer: Claude Code, Codex, or
Nylorun's own agent. No Docker and no account.

You need Node 24, and a Mac with an Apple chip (macOS 14 or later) or Linux with KVM.

```sh
npm install --global nylorun@beta
nylorun serve        # or open the Nylorun app
```

Then tell your agent: *Use Nylorun when work needs its own computer, away from my files. Run nylorun guide
to learn how.*

| Command | Does |
| --- | --- |
| `nylorun guide` | Prints what an agent needs to know |
| `nylorun tasks` | Lists tasks; `create`, `link` or `delete` one |
| `nylorun run <task> --add <folder>` | Starts a task on a fresh computer, with a copy of the folder |
| `nylorun exec <run or computer> -- <command>` | Runs a command there, or opens a terminal |
| `nylorun finish <run> --result <text>` | Ends a run, with what came out |
| `nylorun runs`, `nylorun computers` | Lists them; stop or delete one, or make a computer of your own |
| `nylorun copy <from> <to>` | Copies files to a computer (`<computer>:<path>`) or from it |
| `nylorun serve` | Runs Nylorun here without the app |
| `nylorun init <path>` | Writes an agent folder. `--example` adds an MCP server |
| `nylorun check [<dir>...]` | Compiles agent folders and prints every problem by file and line. `--fix`, `--explain`, `--json` |
| `nylorun run <dir> "<message>"` | Runs an agent folder once with Nylorun's own agent, and prints its answer |
| `nylorun migrate folder <dir> --to <format>` | Moves a folder to a later format |

`nylorun <command> --help` lists each one's options. 

- [Computers, tasks and runs](https://github.com/nylorun/agents/blob/main/docs/run/tasks.md)
- [Run an agent folder once](https://github.com/nylorun/agents/blob/main/docs/run/local.md): keys,
  approvals and settings
- [Write an agent](https://github.com/nylorun/agents/blob/main/docs/build/README.md)
- [Moving from earlier releases](https://github.com/nylorun/agents/blob/main/docs/upgrading/migration.md)
  if you used `nylorun up`, `apply` or `studio`
