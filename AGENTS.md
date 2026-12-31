# nylorun/agents — agent guidance

> The open-source Nylorun engine: the agent folder, the harness, and the Runtime for one computer.

This file describes this repo as it is: what each folder holds, the commands, and the rules to keep
when changing it. Setup and the contributor loop are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Map

| Folder | Holds |
| --- | --- |
| `core/` | `@nylorun/core`: shared definitions, contracts, manifest identity and agent folders. `core/scripts/build-plugins.mjs` compiles `plugins/` into `core/src/plugins/bundle.generated.ts`; the plugins' tools, requirements and instructions are code, in `core/src/plugins/builtins.ts` |
| `harness/` | `@nylorun/harness`: the agent loop. `HOST_CONTRACT.md` is its public host contract |
| `plugins/` | The Runtime's own Agent Plugins, one folder per capability (`nylorun-memory`, `nylorun-sandbox`, ...), each a plain Agent Plugins 1.0 package: `plugin.json`, `mcp.json` and `skills/` |
| `runtime/shared/` | `@nylorun/runtime`: the code every Runtime runs, published as `@nylorun/runtime/shared/*`: model calls, MCP connections, sandbox tools, approval rules |
| `runtime/local/` | `@nylorun/local` (private): the local Runtime: computers, tasks and runs behind one HTTP API, bundled into the CLI. The desktop app starts it. `log/` is its event log program (Rust) |
| `images/computer-core/` | The small computers an agent's `environment.json` names, with a `smoke.sh` |
| `sdks/agents/` | `@nylorun/agents`: agents in TypeScript, and the client of a server Runtime |
| `cli/nylorun/` | `nylorun`: the commands over the local Runtime (`guide`, `tasks`, `run`, `exec`, `finish`, `runs`, `computers`, `copy`), `serve`, and `init`, `check` and `migrate` for folders |
| `integrations/harbor/` | `nylorun-harbor` (Python): runs an agent folder as a Harbor agent through `nylorun run --computer stdio`, and the QA agent (`qa/`) with its tasks. `pytest integrations/harbor/tests` |
| `scripts/` | Validation and release tooling |
| `docs/` | The user docs (`build/`, `run/`, `a2a/`, `reference/`, `upgrading/`) |
| `.changeset/` | Pending release notes |

## Boundaries

- The server Runtime is Nylorun Managed Agents' and lives elsewhere. It takes this code as published
  packages, so a change to `core/`, `harness/` or `runtime/shared/` reaches it at the next release:
  keep their exports, or give the change a minor version and say what replaces them.
- The local Runtime stays small: no accounts, no key storage, no database. What an organization needs
  belongs in a server Runtime.
- The local Runtime's API is `core/src/runtime-api/`: its schemas, types and client. The desktop app
  (nylorun/desktop) uses it from the released package. What can only be of one computer (images, plugins,
  models, `host`, `apply`) stays apart from what a Runtime in the cloud can also answer.
- An agent behaves the same on both. Code that decides behaviour goes in `core/`, `harness/` or
  `runtime/shared/`, never in one Runtime.
- `scripts/check-boundaries.mjs` holds which package may use which.
- Use the domain terms as the code does: Tenant, Agent, agent manifest, harness, Runtime API.
- Comments explain the code. Say why a change was made in its pull request and commits. Name no
  internal plan, decision or roadmap item in code, comments, test names, messages or docs.
- A change to behaviour a page in `docs/` or a package README describes updates that page in the
  same change. The user docs are in [`docs/`](docs/README.md); docs.nylorun.com documents
  Nylorun Managed Agents and still serves the JSON Schemas (`/schemas/`) and the A2A extension
  URIs, which redirect here.
- A package change needs a changeset (`npm run changeset`); a change under `runtime/local/` needs a
  `nylorun` changeset. Changelogs are generated: never hand-edit a `CHANGELOG.md` for a
  new entry.
- Releases: `npm run release:prepare` on a branch, then a release PR; merging it publishes on
  npm's `beta` channel. Moving `latest` is an administrator's step: never run **Promote to
  latest** yourself.
- Don't commit secrets, `.env` files, tokens or build output.

## Commands

```bash
npm run setup     # install, and build every package
npm run check     # build and the standard checks
npm test          # package and tooling tests
npm run check --workspace @nylorun/runtime   # one package
```

## Verifying your work

Run these before you report a task done, and paste their output:

| Check | Command | Healthy result |
| --- | --- | --- |
| Build and standard checks | `npm run check` | Exits 0 |
| Tests | `npm test`; set `NYLORUN_LOG_PROGRAM` as [runtime/local](runtime/local/README.md) says, or its session tests are skipped | Every test passes; none skipped that passed before |
| One package | `npm run check --workspace <package>` | Exits 0, for each package you changed |
| Release notes | `npx changeset status` | A changeset for each package you changed |

If a check fails, fix the code, not the check or the test. A bug fix starts with a test that fails for
the reason you expect, committed before the fix.

## Mistakes to avoid

Corrections for mistakes agents have made in this repo more than once. Add one, with what to do
instead, when a mistake happens a second time.

- None recorded yet.
