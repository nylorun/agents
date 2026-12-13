# Your project

The generated tree, how it publishes your agents, and where state lives.

`npm create @nylorun/agent@beta my-agent` writes a TypeScript project and installs its
dependencies. It starts nothing and writes no `.nylorun/`: `nylorun start` does that.

```text
my-agent/
  agents/
    assistant/agent.ts
    index.ts
  runtime/
    scratch.runtime.json
  src/main.ts
  package.json
  tsconfig.json
  README.md
  .env.example
  .gitignore
```

After `nylorun start`:

```text
  .nylorun/
    link.json
    credentials.json
```

Start the project's Tenant and let it run sandboxes, then run the project:

```sh
npx nylorun@beta start
npx nylorun@beta local sandbox enable   # once per Tenant
npm run dev
```

`src/main.ts`, shortened:

```ts
import { readFile } from "node:fs/promises";
import { createClient } from "@nylorun/agents";
import { agents } from "../agents/index.js";

const client = await createClient();
const { $schema: _, ...runtime } = JSON.parse(
  await readFile(new URL("../runtime/scratch.runtime.json", import.meta.url), "utf8"),
);
for (const agent of agents) {
  const { manifest } = await client.agents.publish({ agent, runtime });
  console.log(`Published agent ${agent.id} v${manifest.version}`);
}

const session = await client.createSession({ agent: agents[0]!.id, message: "Say hello." });
for await (const event of session.observe()) {
  // prints the assistant's reply, and stops when the turn ends
}
```

It publishes each agent in `agents/index.ts` as its next version, with the runtime section in
`runtime/scratch.runtime.json`: kind `pod` (a sandbox on the Tenant's cluster, with its own
`/workspace`) and no network. It then opens one session on the first agent, sends
"Say hello.", prints the reply, and exits. No code of the project runs during a session: the
Runtime runs the agents from what was published.

`createClient()` finds the Runtime through the Project link, or through `NYLORUN_RUNTIME_URL` and
`NYLORUN_SERVER_KEY`. The session owns its sandbox, deleted with the session. A session keeps the version it opened on: under `npm run dev`, each edit
publishes a new version and opens a new session on it.

Until `local sandbox enable` has run, publishing works but the session is refused with
`409 sandbox_unavailable`. An agent that needs no sandbox can use `"kind": "none"`.

The starter's assistant has no tools. A comment in `agents/assistant/agent.ts` shows how to add
a remote [MCP server](build/mcp.md). A code tool (`tool({ run })`) is refused when it is
published.

## Agent folders

An agent can also be a folder of Markdown and JSON, with no TypeScript: `AGENT.md`, and
`mcp.json`, `skills/`, and `runtime.json` when it needs them. `nylorun` writes, checks, and
publishes one, and talks to it:

```sh
npx nylorun@beta init agents/hello --example
npx nylorun@beta check agents/hello
npx nylorun@beta apply agents/hello
npx nylorun@beta chat hello
```

`init <path>` names the agent after the path's last segment, and `--example` adds an `mcp.json`
and a `README.md` that explains it. `check` compiles the folder offline. `apply` publishes its
next version. See [Agent manifests](build/agent-manifests.md).

## Scripts

| Script | Command | Role |
| --- | --- | --- |
| `dev` | `tsx watch --env-file-if-exists=.env src/main.ts` | Publish the agents and run one session, and again on every source edit. |
| `build` | copy the `agents` assets and `runtime/`, and run `tsc` | Produce `dist/`. |
| `start` | `node dist/src/main.js` | Publish the agents and run one session, once, as a deploy step. |
| `check` | `tsc --noEmit` | Typecheck. |

Production dependencies are `@nylorun/agents` and `zod`. The project does not install the CLI,
Studio, or Runtime; run them with `npx`.

## Where state lives

| Location | Contents | Commit? |
| --- | --- | --- |
| Project `.nylorun/` | Project link, application key, and management key. | No |
| `~/.nylorun/tenants/<name>/` | The Tenant's Host root: its files, Docker Compose files, and vault key. `NYLORUN_HOME` replaces the directory. | No |
| Docker volumes | Postgres, Restate, S2, the object store (RustFS), and `workspaces` (the harness's sandbox files; the volume keeps its name). | No |
| The cluster's namespace `nylorun-sbx-<tenant>` | The sessions' sandbox pods and their volumes. | No |
| `.env` | The model provider the first `start` seeds. | No |

Deleting `.nylorun/` unlinks the project without deleting the Tenant. Run
`npx nylorun start --tenant <name>` to link it again.

Outside this machine, set `NYLORUN_RUNTIME_URL` and `NYLORUN_SERVER_KEY` instead of relying on
the link. See [Docker Compose](deploy/vm.md).

## Next step

- [Build](build/README.md): Change the agent and add tools.
- [Local Tenants](run/tenants.md): Start, stop, and reset the Tenant.
