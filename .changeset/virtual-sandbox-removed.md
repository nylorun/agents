---
"@nylorun/core": minor
"@nylorun/runtime": minor
"@nylorun/agents": minor
"nylorun": minor
"@nylorun/admin": patch
---

The virtual sandbox is removed: every sandbox is a pod on Kubernetes, locally too. An Agent's kind is `pod` (a sandbox with its own `/workspace` volume) or `none`. No protocol change: `virtual` still parses in what was saved before.

- `PUT /v1/agent-manifests/{name}` refuses `runtime.kind: "virtual"` with `400 virtual_sandbox_removed`, saying to set it to `pod` or `none`; `agentManifests.save` refuses it before sending, and an agent folder whose `runtime.json` names it does not compile (`virtual_sandbox_removed`). `virtualKindRefusal`, `RUNTIME_KINDS` and `VIRTUAL_KIND_REMOVED` in `@nylorun/core/contracts` say the same. Skills need kind `pod`.
- An Agent saved with kind `virtual` still reads (`compute.state: "stopped"`) and runs nothing: a session, a turn, a snapshot or a restore on it, and a new Agent or fork from such a version, is `409 virtual_sandbox_removed`, naming the move. `PUT /v1/agents/{id}` with a `pod` version of its manifest gives it a pod in place on any Runtime with sandbox pods (Host feature `computer-move`), keeping its id, sessions, memory, vault and triggers; `from` may name one of its own disk versions.
- On a Runtime whose pods are computers, an app's sandbox tool call (`POST /v1/sessions/{id}/sandbox/{tool}`) waits for the Agent's pending disk seed (a restore's, a fork's, `from`'s), as a turn's does, instead of reaching the new, empty volume; past `pods.readyDeadlineMs` it is `409 agent_busy`. The Tenant's in-process harness now reaches computers too.
- `NYLORUN_SANDBOX` and the seed's `sandbox.backend` are accepted and ignored. `GET /v1/tenant/sandbox` and the Tenant status report `backend: "local"` while the Tenant's sandboxes service is ready, else none with the reason.
- `@nylorun/runtime`: the virtual backend and its `just-bash` dependency are gone from the package and the image, and so is `probeSandboxBackends` (`@nylorun/runtime/node`). `startEphemeralRuntime` takes `pods` instead of `sandboxBackend`. `@nylorun/runtime/testing` exports `localComputers()`, pod Agents for tests without a cluster (it isolates nothing), and `fakeSandboxes()`.
- `nylorun local sandbox enable` takes `--context` optionally: without it, it uses `kind-nylorun`, else `orbstack`, else `docker-desktop`, and says how to make a cluster when there is none. `nylorun doctor` reports the cluster sandboxes run on, `nylorun start` says when the Tenant has none, and `nylorun migrate pod` rewrites `"kind": "virtual"` to `"pod"` in a project's JSON files. `nylorun migrate v8` writes kind `pod` where it wrote `virtual`.

To migrate: snapshot each virtual Agent's disk before upgrading, make a local cluster (`kind create cluster --name nylorun`) and run `nylorun local sandbox enable`, run `nylorun migrate pod`, save the agents again, and move each virtual Agent with `nylorun agents put <id> --manifest <name>`.
