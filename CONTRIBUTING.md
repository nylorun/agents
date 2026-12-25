# Contributing

[AGENTS.md](./AGENTS.md) maps the folders and lists the rules to keep, and
[Packages](./docs/reference/packages.md) says what each one publishes.

## First run

Use **Node 24 and npm 11** (CI pins 24.22.3 and 11.15.0; matching majors is enough) on macOS or Linux.
On Windows, work inside [WSL2](https://learn.microsoft.com/windows/wsl/install). With nvm:

```sh
nvm install
nvm use
npm install --global npm@11.15.0
npm run setup
```

Setup installs the lockfile and builds every package. Then run an agent with your build:

```sh
node cli/nylorun/dist/cli.js init /tmp/hello
node cli/nylorun/dist/cli.js run /tmp/hello "Say hello"
```

The packages compile with the TypeScript 7 native compiler; `typescript` is aliased to the TypeScript 6
bridge for scripts that use the compiler API.

## Development

| Command | Use |
| --- | --- |
| `npm run build` | Build every package |
| `npm test` | Run the package and tooling tests |
| `npm run check` | Build, then run every standard check. `-- --built` skips the build |
| `npm run check --workspace @nylorun/harness` | One package |
| `npm run test:docs` | Check the snippets marked `<!-- doc-test: … -->` |

The local Runtime's session tests need its event log program, a small Rust build:

```sh
(cd runtime/local/log && cargo build --release)
export NYLORUN_LOG_PROGRAM=$PWD/runtime/local/log/target/release/nylorun-log
```

Doc tests check a README's or guide's code block when an HTML comment on the line before it says how
(`scripts/doc-tests.mjs`): `<!-- doc-test: folder <name> <path> -->` writes the block as `<path>` of
the agent folder `<name>` and compiles the folder as `nylorun check` does;
`<!-- doc-test: tool-policy -->` checks each rule against the tool policy schema (`tool-policy refused`
for a rule shown as wrong); `<!-- doc-test: typescript -->` typechecks a self-contained block. Mark a
snippet a reader would copy.

## Pull requests

Keep changes focused and test observable behavior. For a package release, add a short change
description with `npm run changeset`, and select the affected packages and version impact. Changes that
reach no package need none. Run `npm run check`.

CI runs the same checks on every pull request and in the merge queue. A change to
`.release/plan.json` also packs the release and installs it. A merged release PR publishes on npm's
`beta` tag.

| Problem | Action |
| --- | --- |
| Toolchain mismatch | Use Node 24 and npm 11; setup prints the detected versions |
| Missing or stale package build | Run `npm run setup` |
| Interrupted release preparation | Inspect the diff; do not blindly rerun or discard it |

Contributions are licensed under [Apache-2.0](./LICENSE); no CLA is required. Report vulnerabilities
through [SECURITY.md](./.github/SECURITY.md), not public issues.
