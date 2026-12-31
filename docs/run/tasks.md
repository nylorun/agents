# Computers, tasks and runs

Give an agent a computer of its own for each piece of work, on your own computer. It can be Claude Code,
Codex or any other agent you use, or Nylorun's own.

- A **task** says what to do and which computer it needs. It is a folder you can edit and share.
- A **run** is one try at a task, on a fresh computer. It works on a copy of your files.
- A **computer** is a small virtual machine. Several work at once, and the rest wait their turn.

You need a Mac with an Apple chip (macOS 14 or later), or Linux with KVM.

## Start

On a Mac, the Nylorun app has everything, and installs the `nylorun` command. Without the app, start
Nylorun in a terminal and leave it open:

```sh
npm install --global nylorun@beta
nylorun serve
```

Then tell your agent, in its own chat:

```text
Use Nylorun when work needs its own computer, away from my files. You can create and manage computers,
tasks and runs with the nylorun command. Run nylorun guide to learn how.
```

## A run

```sh
nylorun tasks create test-checkout          # then edit the files it names
nylorun run test-checkout --add .           # a fresh computer, with a copy of this folder
nylorun exec 1 -- npm test                  # a command on the computer of run 1
nylorun finish 1 --result "All tests pass"  # end it, with what came out
nylorun runs                                # every run, and its result
```

Whoever starts the run does the work, and the run is shown under their name. With `--by Nylorun`,
Nylorun's own agent does it, with your model provider's key.

`--add` takes a folder, a file or the `https` address of a Git repository, and may come more than once.
A folder is copied as it is now, with its Git history. Files that Git ignores, `node_modules` and `.env`
stay behind. Your own files change only when you apply the run's changes, in the app.

Before a run starts, everything its task needs must be here: the image, each secret and, for Nylorun's
own agent, a model. When something is missing, no run starts and the command says what to add.

## A task

A task is an [agent folder](../build/agent-manifests.md): `AGENT.md` says what to do, and
[`environment.json`](../build/agent-manifests.md#environmentjson) which computer it needs.

```json
{
  "image": "swe",
  "network": { "access": "limited", "allowedHosts": ["registry.npmjs.org"] },
  "setup": "npm install --global pnpm",
  "credentials": [{ "name": "STRIPE_TEST_KEY", "hosts": ["api.stripe.com"] }],
  "resources": { "cpus": 2, "memory": "4GiB", "disk": "10GiB" }
}
```

`base` has Linux, Git, Python and Node. `swe` adds a browser. Any other image works by its address.
Commands see a placeholder for each secret, and the value is added only to requests to its `hosts`.

Tasks live in `~/.nylorun/tasks`. `nylorun tasks link <folder>` uses one from where it is, such as a
repository. An agent that does a run finds the whole task, with its skills, in `/workspace/.task`.

## A computer of your own

```sh
nylorun computers create scratch
nylorun copy . scratch:            # files to it, or back: nylorun copy scratch:out .
nylorun exec scratch               # a terminal
nylorun computers delete scratch
```

A computer nothing uses stops after a minute, or after 10 minutes in a run your own agent does. Its
files stay, but programs left running on it end. The next command starts it again.
Programs left running end, and `nylorun exec` says so.

## An HTTP API

The app and the command use one API on `127.0.0.1`. Its address and key are in
`~/.nylorun/runtime.json` while Nylorun runs. `nylorun serve` also prints them as one JSON line. Every
request carries the key as `Authorization: Bearer <key>`. In TypeScript, `runtimeClient` of
`@nylorun/core/runtime-api` has a method and a type for each request.

| Request | What it does |
| --- | --- |
| `GET /v1/computers`, `POST /v1/computers` | Every computer; make one, with a `name`, an `environment` (the format of `environment.json`) and `idleStop` in seconds |
| `POST /v1/computers/{name}/stop`, `DELETE /v1/computers/{name}` | Stop or delete one. Stopping the computer of a run stops the run |
| `GET /v1/computers/{name}/exec` | A WebSocket that runs one command. `{name}` is a computer, or the number of a run |
| `GET /v1/tasks`, `GET /v1/tasks/{name}` | Every task; one with its files, and what it still `needs` |
| `PUT /v1/tasks/{name}`, `DELETE /v1/tasks/{name}` | Write `files`, copy a task (`from`), link a `folder`, and add or remove plugins |
| `GET /v1/runs`, `POST /v1/runs` | Every run; start one with a `task`, `resources` and, when another agent does it, `by`. `409` with `needs` when something is missing |
| `GET /v1/runs/{id}`, `DELETE /v1/runs/{id}` | One run, with its `status` (`queued`, `running`, `waiting`, `completed`, `failed`), `result` and `files` |
| `GET /v1/runs/{id}/events` | Every event, then each new one, as server-sent events. `?after=<n>` starts later |
| `POST /v1/runs/{id}/messages` | Sends a `message` to Nylorun's own agent |
| `POST /v1/runs/{id}/answers` | Answers a waiting rule: `id` (its `effectId`) and `approved`. With `always`, the tool also runs from now on |
| `POST /v1/runs/{id}/stop`, `POST /v1/runs/{id}/finish` | Stop a run; end one another agent did, with a `result`, `files` to keep and `failed` |
| `GET /v1/runs/{id}/files/{file}` | A file of the run. `changes.patch` is what it changed, as a Git patch |

These belong to the computer Nylorun runs on:

| Request | What it does |
| --- | --- |
| `POST /v1/runs/{id}/apply` | Writes the run's changes to your folders: all of them, or none when a file is no longer as it was |
| `GET /v1/images`, `PUT /v1/images/{name}`, `DELETE /v1/images/{name}` | The two images, `base` and `swe`: download, update or delete one |
| `GET /v1/plugins`, `GET`, `PUT` and `DELETE /v1/plugins/{name}` | Plugins to copy into tasks, from `files` or a `zip` in base64 |
| `GET /v1/host`, `PATCH /v1/host` | This computer's space and limits: `computersAtOnce`, `keepDays`, `defaultModel` |
| `GET /v1/models` | Model providers, and whether your key for each works |

The `exec` socket asks for the protocols `nylorun` and `key.<key>`. The first message is JSON: `command`
(a list of words), and optionally `cwd` and, for a terminal, `screen` with `rows` and `cols`. After that,
binary messages are the command's input, and `{"end":true}`, `{"kill":true}` and `{"screen":{...}}`
control it. The answer is `{"started":true,"restarted":false}`, then output as binary messages whose first
byte is 1 for standard output or 2 for standard error, and last `{"exit":0}`.

## Where it is kept

Everything is in `~/.nylorun`: tasks, plugins, runs, images and computers. A run of Nylorun's own agent
that was open when Nylorun stopped goes on from its last saved step. A tool call it was in the middle of
is reported to the model as interrupted, not run again. A run of another agent ends there.
