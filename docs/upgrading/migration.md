# Moving from earlier releases

What to change when you upgrade past a release that removed something.

## `nylorun serve` runs computers, tasks and runs

From `nylorun` 0.48.0-beta, `nylorun serve` keeps everything in `~/.nylorun` and takes no project folder and
no `--data`. Link a folder of a project with `nylorun tasks link <folder>`. Its HTTP API is new: a session is
now a run of a task ([the requests](../run/tasks.md#an-http-api)). Sessions of earlier releases are not read.
`nylorun run <folder> "<instruction>"` works as before.

## The server left this repository

This repository no longer holds a server Runtime. Gone with it are the Docker Compose stack, Studio,
the Helm chart, the sandboxes service, `@nylorun/admin`, `@nylorun/create-agent`, `@nylorun/cli`, and
the commands that talked to a server (`up`, `down`, `start`, `apply`, `chat`, `studio`, `tenant`,
`sessions` and the rest). The versions already published stay on npm and ghcr.io, and get no more
releases.

- To run an agent yourself, use [`nylorun`](../run/tasks.md). It needs no
  Docker and no installation.
- To run agents for a team or in the cloud, use [Nylorun Managed Agents](https://docs.nylorun.com).
- `@nylorun/runtime` now holds only `@nylorun/runtime/shared/*`, the code every Runtime runs.
- `@nylorun/agents/studio-embed` is gone with Studio.

## environment.json replaces runtime.json

An agent plugin folder (an `AGENT.md` with no `format`) names its computer in
[`environment.json`](../build/agent-manifests.md#environmentjson) and refuses a `runtime.json`.
`npx nylorun@beta migrate folder <dir> --to plugin` rewrites it.

## Flows removed

A folder with a `flow.json` no longer compiles (`flow_removed`), nor does an agent built with `flow()`.
Write the steps as the instructions of an agent with [subagents](../build/subagents.md), or as a script
in a [skill](../build/skills.md).
