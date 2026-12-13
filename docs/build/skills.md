# Skills

Load an Agent Skills catalog folder that the harness serves to the model, and run its scripts in the sandbox.

Load Agent Skills from a local catalog folder with `.skills(path)`:

<!-- doc-test: typescript -->
```ts
import { Agent, createClient } from "@nylorun/agents";

export const assistant = Agent({ id: "assistant", name: "Order assistant" })
  .instructions("Follow the refund skill for refunds.")
  .skills("./assistant-skills");

const client = await createClient();
await client.agents.publish({ agent: assistant, runtime: { kind: "pod" } });
```

`.skills()` reads files, so it is on the `Agent` from `@nylorun/agents`, not
from `@nylorun/agents/define`. In an [agent folder](agent-manifests.md#skills),
the catalog is the folder's `skills/`, one `skills/<name>/SKILL.md` per skill.

Each subdirectory under the catalog must contain a `SKILL.md` with YAML
frontmatter (`name`, `description`) per [Agent Skills](https://agentskills.io/home).
The secrets a skill's scripts read are listed apart from it; see
[Secrets for a skill's scripts](#secrets-for-a-skills-scripts).
Every file of a skill's folder, binary included, is part of the agent manifest.

```text
assistant-skills/
  lookup-order/SKILL.md
  refund/
    SKILL.md
    references/policy.md
```

`.skills(directory)` takes no options. Each call adds one catalog, and the
catalog is named after its folder (`assistant-skills`), so two catalogs whose
folders have the same name fail the build. Skill names are unique among the
agent's skills, a plugin's included.

Skills need a sandbox: publish an agent with skills with a runtime of kind
`pod`. A publish with skills and a runtime of kind `none`, or no runtime
section, is refused with `422 manifest_inconsistent`, and `nylorun check`
refuses such a folder offline.

## Files

The manifest names each file by path and SHA-256 (`skills.<name>.files`). The
build skips `.git/`, `node_modules/`, OS files such as `.DS_Store`, and `.env`
and `.env.*` files. No file and no count of files has a limit of its own: one
skill's files hold at most the Tenant's skill limit together (2 GiB by default;
`npx nylorun tenant settings skills`), and a runtime section's
`limits.skills.totalBytes` may set a lower one. The publish checks it.

`client.agents.publish` and `npx nylorun apply` upload the files the Runtime
does not hold, then publish the agent. The Runtime refuses a manifest that
names a file it lacks (`400 definition_files_missing`, with the hashes in
`details.missing`). `client.files` uploads them by hand:
`PUT /v1/files/sha256:<hex>` with the raw bytes, and `HEAD` to check. See the
[Runtime API](../reference/runtime-api.md).

## Serving

The harness serves the skills, with no call to your process. Our harness writes
the skill catalog into the model's instructions and offers two tools:

| Tool                  | Input            | Role                                                                                     |
| --------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `load_skill`          | `{ name }`       | The skill's `SKILL.md` body and the paths of its other files                             |
| `read_skill_resource` | `{ name, path }` | One text file of the skill. Offered when a skill has files besides its `SKILL.md`.        |

Our harness reads a skill's files from the Runtime as it needs them, and puts
at most 10 MiB of one file into the model's context. `read_skill_resource`
refuses a binary file (`skill.binary_resource`) and a larger one
(`skill.resource_too_large`); the model uses those in the sandbox.

Before each sandbox call, our harness puts each skill's files read-only under
`/skills/<name>@<hash>/`, so the model can run a skill's scripts with `bash`.
`<hash>` is 12 hex characters of the SHA-256 of the skill's file list, so each
version of a skill has its own folder. A folder is written once and never
replaced: sessions on different versions of an agent can share a workspace,
and run turns at once, without changing each other's files. The instructions
and `load_skill`'s `sandboxPath` give the folder. In a `SKILL.md`, name the
skill's files by paths relative to its own folder, never `/skills/<name>/`. A
[custom harness](harness.md) serves skills its own way, or not at all.

Each call of a skill names it: `tool.completed` and `session.toolCalls()` carry
`skill` for `load_skill` and `read_skill_resource`, and for a sandbox tool whose
input names the skill's folder, with the skill's `plugin` when a plugin brought
it. See [Events](../run/events.md).

## Skills only a person starts

A `SKILL.md` that sets `disable-model-invocation: true`, as Claude Code's skills
can, is kept from the model until a person starts it: it is left out of the
catalog and refused by `load_skill` until a person names it. The manifest
carries it as the skill's `disableModelInvocation: true`.

```markdown title="skills/review/SKILL.md"
---
name: review
description: Review a design with independent reviewers.
disable-model-invocation: true
---
```

A person starts it with a message's `skill`, which names one of the agent's
skills for that turn:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = await client.createSession({ agent: "designer" });
await session.input("Review docs/design.md.", { idempotencyKey: "m1", skill: "review" });
```

The model is offered the skill for that turn and told the person started it;
the next turn keeps it hidden again unless its message names it too. An agent
used as a tool never gets such a skill. A name the agent doesn't have is
`400 unknown_skill`, and a message naming a skill waits for a turn of its own
instead of steering one. Over A2A, a new message names it in `metadata.skill`.
The Runtime announces this as the Host feature `person-started-skills`.

## Secrets for a skill's scripts

A skill whose CLI needs a key, such as `gh` or `aws`, gets it from an
`environment_secret` of the workspace the session runs in, without the value
entering the sandbox: the sandbox's egress adds it to requests to the secret's
`allowedHosts`. See [Secrets and credentials](../run/credentials.md). In an
[agent folder](agent-manifests.md#skills), list the environment variables a
skill's scripts read in `AGENT.md`'s `skills` block, and declare each as a
slot in `runtime.json`:

<!-- doc-test: folder pr-bot AGENT.md -->
```markdown title="pr-bot/AGENT.md"
---
name: pr-bot
description: Opens pull requests.
skills:
  open-pr:
    secrets: [GH_TOKEN]
---
Open a pull request for the change the user describes.
```

<!-- doc-test: folder pr-bot runtime.json -->
```json title="pr-bot/runtime.json"
{
  "kind": "pod",
  "secrets": {
    "GH_TOKEN": { "type": "environment_secret", "required": true, "allowedHosts": ["api.github.com"] }
  }
}
```

<!-- doc-test: folder pr-bot skills/open-pr/SKILL.md -->
```markdown title="pr-bot/skills/open-pr/SKILL.md"
---
name: open-pr
description: Opens a pull request on GitHub with the gh CLI.
---
Run `gh pr create --fill` in the repository under /workspace.
```

The list becomes the skill's `secrets` in the harness section. Each must be an
`environment_secret` or `environment_variable` slot of the runtime section;
`nylorun check` and the publish refuse a gap (`manifest_inconsistent`).
Without the slot in `runtime.json`:

```text
$ npx nylorun check pr-bot
pr-bot/AGENT.md:6:14 error: harness.skills.open-pr.secrets "GH_TOKEN" is not a secret slot in runtime.secrets
pr-bot: 1 error
```

Write the value into the workspace its sessions run in, before or after the
first session opens there: `npx nylorun workspaces secrets put <workspace> GH_TOKEN`,
with the value on standard input.

`secrets` in a skill's `SKILL.md` frontmatter is deprecated, since Agent Skills
does not define it. An agent folder refuses it (`skill_secrets`), and
`npx nylorun check --fix` or `npx nylorun migrate folder` moves the list to
`AGENT.md`. `.skills()`, `.plugin()`, `composeManifest()` and `nylorun apply`
on the deprecated [three-file format](agent-manifests.md#three-files) still
read it; `.skills()` emits a `DeprecationWarning`. A skill whose `secrets` is
not a list of environment variable names is skipped with a warning.

To install the CLI itself, give the pod runtime `setup` commands or input
`files`, which run when the workspace's disk is made or reset. See
[runtime.json](agent-manifests.md#runtimejson).

`.plugin()` can also contribute skills from an Agent Plugin package. See
[Plugins](plugins.md).

## Next step

- [Plugins](plugins.md): Load an Agent Plugin package.
- [Agent builder](agent.md): Reuse servers and instructions, and publish the agent.
