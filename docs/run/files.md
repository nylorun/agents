# Files

Upload files, send them in a message, read a session's or a workspace's files, and read large tool results.

<!-- doc-test: typescript -->
```ts
import { readFile } from "node:fs/promises";
import { createClient } from "@nylorun/agents";

const client = await createClient();
const session = client.session("support-u_7c41");

const uploaded = await client.artifacts.upload(await readFile("brief.pdf"), {
  name: "brief.pdf",
  sessionId: session.id,
  contentType: "application/pdf",
});

await session.inputParts(
  [
    { type: "text", text: "Summarise this brief." },
    { type: "file", artifactId: uploaded.artifact.artifactId },
  ],
  { idempotencyKey: crypto.randomUUID() },
);
```

Files are artifacts: a named file, or a folder, with numbered versions, kept in the Tenant's
object store. A session's uploads, the files its agent saves, and its large tool results are
artifacts of the session; files you upload into a [workspace](workspaces.md) with no session
are the workspace's. A workspace's `/workspace` disk is something else: see
[The `/workspace` disk and artifacts](#the-workspace-disk-and-artifacts).

## API

`client.artifacts` wraps `/v1/artifacts`:

| Method                                                                  | HTTP                                                       | Does                                                                         |
| ----------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `upload(body, { name, sessionId?, workspace?, contentType?, labels? })` | `POST /v1/artifacts?name=…`                                | Create an artifact. Its first version is the body.                           |
| `uploadVersion(id, body)`                                               | `POST /v1/artifacts/{id}/versions`                         | Add a version.                                                               |
| `list({ sessionId?, workspace? })`                                      | `GET /v1/artifacts`                                        | List artifacts, oldest first.                                                |
| `page({ sessionId?, workspace?, kind?, labels?, limit?, cursor? })`     | `GET /v1/artifacts?limit=…`                                | Page artifact metadata, newest first. `limit` defaults to 50, at most 200.  |
| `get(id)`                                                               | `GET /v1/artifacts/{id}`                                   | Metadata and every version.                                                  |
| `download(id, { version?, range? })`                                    | `GET /v1/artifacts/{id}/versions/{v}/content`              | Bytes through the Runtime, with `Range`.                                     |
| `link(id, { version?, expiresIn?, file? })`                             | `POST /v1/artifacts/{id}/links`                            | A credential-free URL, valid at most 15 minutes. A folder's opens its zip, or with `file` that one file. |
| `tree(id, { version? })`                                                | `GET /v1/artifacts/{id}/versions/{v}/tree`                 | A folder's files: path, size, SHA-256 and media type.                        |
| `file(id, path, { version?, range? })`                                  | `GET /v1/artifacts/{id}/versions/{v}/files/{path}`         | One file of a folder.                                                        |
| `diff(id, { version?, from? })`                                         | `GET /v1/artifacts/{id}/versions/{v}/diff`                 | The files added, removed and changed from `from` (default the version before). |
| `zip(id, { version? })`                                                 | `GET /v1/artifacts/{id}/versions/{v}/zip`                  | A folder as a zip.                                                           |
| `delete(id)`                                                            | `DELETE /v1/artifacts/{id}`                                | Delete the artifact, every version and its links.                            |

A version defaults to the latest (`latest` in the path). An upload past the Tenant's per-file
limit or its total stores nothing (`413 limit_exceeded`). Routes and schemas are on
[the Runtime API](../reference/runtime-api.md#artifacts).

### Whose files

| Upload with                 | The artifact belongs to                                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `sessionId`                 | The session, in the session's workspace. It appears in the session's history as `artifact.created`.            |
| `workspace`, no `sessionId` | The workspace. Deleting the workspace deletes it.                                                                |
| Neither                     | The Tenant, for every session to name in a message, and for an agent's runtime `files`.                         |

Naming both a session and another workspace than the session's is `400`. Acting for a person,
an upload names one of their sessions, and the lists hold only their sessions' artifacts.

`list` and `page` filter the same way: `sessionId` keeps that session's artifacts, and
`workspace` keeps a workspace's, its sessions' and its uploads:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.artifacts.upload("region,revenue\nemea,120\n", { name: "revenue.csv", workspace: "projects/acme" });

const files = await client.artifacts.list({ workspace: "projects/acme" });
for (const file of files) console.log(file.artifactId, file.name, file.sessionId ?? "(workspace)");
```

An artifact's `sessionId` names its session. The folder artifact that holds a workspace's
[disk versions](workspaces.md#disk-versions) names its workspace in `agentId`, and changes only
through the workspace's snapshot and versions calls (deleting it here is `409`).

## Files in a message

A message's file parts name artifacts: `{ type: "file", artifactId, version? }`, a version or
the latest. Any file may be sent, within the Tenant's artifact limits at upload. A message has
at most `messageParts` (32) parts, a [Runtime limit](limits.md). The agent's harness decides
how its model sees each file; see [What the model reads](#what-the-model-reads).

```sh
npx nylorun artifacts upload brief.pdf --session <session-id>
npx nylorun sessions send <session-id> "Summarise this brief." --file <artifact-id>
```

`artifacts upload` prints the new artifact's id; `--to <id>` adds a version instead.
`sessions send` takes `--file <artifact>[@<version>]` once per file. `nylorun artifacts` also
has `list`, `get`, `download`, `tree`, `diff`, `zip`, `link`, and `rm`.

In [Studio](studio.md), attach any file to a message with the paperclip, a paste, or a drop onto
the message card.

## What the model reads

Every model reads `text`. It also reads `image`, `pdf`, `office`, `audio`, or `video` when its
catalog says so or the operator adds the input; the model's `inputs` list says which. See
[Inputs](models.md#inputs).

Our harness decides how each file of the turn reaches the model:

| File                   | What the model gets                                                                                                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A type the model reads | The file itself, in its API's own block (below).                                                                                                                                  |
| A text file            | Its text, inlined as a `<file>` block.                                                                                                                                            |
| Anything else          | A note in its place: `(File "name", type, is not shown: <why>.)`, such as a type no model reads, a type this model does not read, or a file larger than `modelFileBytes` (8 MiB). |

The Runtime converts and resizes nothing. A file the model reads goes in its API's own block:

| File            | How it reaches the model                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Image           | An image input (PNG, JPEG, GIF, or WebP), on every API                                                                 |
| PDF             | Anthropic `document`, OpenAI Responses `input_file`, OpenAI-compatible completions `file` part, or Google `inlineData` |
| Office document | OpenAI Responses `input_file`                                                                                          |
| Audio           | Completions `input_audio` (WAV and MP3 only), or Google `inlineData`                                                   |
| Video           | Completions `video_url`, or Google `inlineData`                                                                        |

The Model Gate only fetches and translates. A part the model or its API cannot take fails the
model call with `unsupported_input`, and a file it cannot fetch (not the session's, missing, or
past `modelFileBytes`) or a request the API cannot carry, such as audio other than WAV or MP3 on
completions, with `invalid_request`, before anything is sent. Neither is retried. Our harness
sends only the types the model reads, so `unsupported_input` reaches a
[custom harness](../build/harness.md) that sends parts as they are. The bytes are only in the
provider request, never in the reported call or the transcript.

### After its turn

The model gets a file's bytes only in the turn that brought it. Later turns show a reference
line in its place:

```text
[Uploaded artifact "name" · <artifactId> v<n> · read_artifact to view]
```

The model reads the file again with `read_artifact`, a tool our harness gives every agent it
runs (a custom harness offers its own). It takes the `artifactId` and a `version` (default the
latest). A file the model reads is shown to it; a text file returns in pages; any other file
fails with `artifact.unsupported`. With a sandbox, it also takes `path`, which copies the whole
artifact into the sandbox for a command to use.

## Files in AG-UI and A2A messages

The AG-UI and A2A endpoints name an [agent](agents.md) (`name` or `name@n`) and take files
inside the message.

* **AG-UI.** A user message's image, audio, video, and document parts are files. Bytes sent
  inline (a `data` source) are stored as an artifact of the thread's session. A `file` source
  with provider `nylorun` names an artifact the caller may read. A thread's messages give each
  file back as a media part whose source is
  `{ type: "file", provider: "nylorun", value: <artifact id> }`.
* **A2A.** A message may carry `raw` and `url` file parts beside its text. The Runtime fetches a
  `url` part itself, and stores each file the same way in the context's session. The Agent
  Card's `defaultInputModes` add the media types the Tenant's model reads. The files a turn
  saves come back as A2A artifacts with `url` parts; see [`files/v1`](../a2a/files/v1.md).

| Limit        | Value                                                                                                                                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One file     | `inlineFileBytes` (20 MiB)                                                                                                                                                                                                                                            |
| Request body | The base64 of one such file plus `requestBodyBytes`: about 27.7 MiB at the defaults                                                                                                                                                                                   |
| File by URL  | AG-UI: refused with `400`, and the Runtime fetches nothing. A2A: fetched by the Runtime within `inlineFileBytes` and 60 seconds, never from a private address unless it is in `NYLORUN_A2A_PUSH_ALLOW_HOSTS`; see [`files/v1`](../a2a/files/v1.md#files-into-a-task). |

The message then goes through the session's usual path, and the harness decides how the model
sees each file, as for any message. When the message is refused, the files it stored are
deleted. A retried message (the same AG-UI message id or A2A `messageId`) reuses the files it
stored the first time.

## The `/workspace` disk and artifacts

A session whose agent version runs a sandbox (kind `pod`) works on its workspace's `/workspace`
disk: a volume the workspace's sessions share, which sandbox tools (`bash`, `read`, `write`,
`edit`, `grep`, `glob`) read and write. Nothing on it is an artifact until it is saved as one:

| Where                       | What it is                                                                                                       | Read it with                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `/workspace`                | The sandbox's files, live, shared by the workspace's sessions. Kept across stops; gone at a reset.               | The sandbox tools; `nylorun sessions exec <id> -- <command>`; or a [disk version](workspaces.md#disk-versions). |
| `/workspace/outputs`        | Saved at the end of each turn as the session's `outputs` folder artifact (below).                               | `client.artifacts`                                                                                             |
| A file `save_artifact` saved | An artifact of the session.                                                                                     | `client.artifacts`                                                                                             |
| A disk version              | A snapshot of `/workspace`, as a version of the workspace's disk-version folder artifact.                       | `client.artifacts` with the `artifactId` from `workspaces.versions(id)`                                        |

### Session outputs

When the session's agent version has a sandbox, our harness gives the agent `save_artifact`,
and when a turn completes, before it ends, saves `/workspace/outputs` as the session's
`outputs` folder artifact. Its versions say `source: "engine"`; a turn that changed nothing adds
none. The folder holds at most `folderEntries` (10,000) files and 1 GiB, our harness's
`outputs.maxBytes`; a folder it skips or fails to save writes `artifact.export.skipped` or
`artifact.export.failed`. A custom harness saves no outputs folder unless it writes one. Since
sessions in one workspace share `/workspace`, each session's outputs folder holds what is in
`/workspace/outputs` when its turn ends.

Studio's session **Files** tab shows the workspace's files (every session's in it) and the
session's own.

### Files the agent makes

When the session has a sandbox, the agent reads its own files with `read`. A text file returns
numbered lines. An image, a PDF, or another file the model reads, known by its extension, comes
back as the file itself, so the agent can look at a chart, a diagram, or a page it rendered:

* **Shown to the model only.** Our harness stores the file as an artifact with
  `audience: "model"`. `get(id)` returns it, but `list` and `page` never do, and it is no file
  of an A2A task. Save a file for the person with `save_artifact` or the outputs folder.
* **Honest failures.** A model that can't read the kind fails with `sandbox.unreadable` before
  anything is stored. A file that doesn't start like its type, or any other binary file, fails
  with `sandbox.binary_file`.
* **A cap per call.** A model call carries at most the 6 newest files from tool results as
  images or documents; older ones in the turn go as a note, and `read_artifact` shows them
  again. Files a person sends are never capped.

## Large tool results

Our harness stores a remote MCP tool result over 32 KiB (as JSON) as a file artifact of the
session, with `source: "engine"`. The tool result records
`{ truncated: true, artifactId, version, contentType, size, preview }`, and the model sees the
preview: the first 4 KiB and the last 1 KiB. Images, audio, and blob resources in an MCP result
become artifacts too; a model that reads images also sees the image.

The model reads more with `read_artifact { artifactId, version?, offset?, length? }`, which
returns up to 32 KiB of a text artifact per call, with `nextOffset` while more remains. Every
agent our harness runs has it, with or without a sandbox. It reaches the session's own artifacts
and the Tenant-wide ones the session's messages named, never another session's.

| Limit                      | Value                                                                         |
| -------------------------- | ----------------------------------------------------------------------------- |
| Result shown inline        | 32 KiB                                                                        |
| Preview of a stored result | First 4 KiB and last 1 KiB                                                    |
| Results of one model step  | 256 KiB shared; past it, a result over 1 KiB is a stub naming its artifact    |
| `read_artifact` per call   | 32 KiB                                                                        |
| MCP answer                 | `toolAnswerBytes` (8 MiB); a larger one fails with `mcp.too-large`            |

Stored results are ordinary artifacts of the session: `list({ sessionId })` lists them,
`download(id)` returns the whole result, and they count toward the Tenant's artifact limits.
When an artifact cannot be stored, for example because those limits are reached, the preview
stays and `dropped` says why the rest is gone. A stored structured result is not checked against
the tool's output schema.

## Next step

- [Workspaces](workspaces.md): Give sessions a shared `/workspace` disk.
- [Sessions](sessions.md): Send file parts on a turn.
