# Files

Give a session files, read the files its agent shares, and read large tool results.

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

A session has two kinds of files, each a named file with numbered versions in the Tenant's object
store:

| Role     | What it is                                                                       | How it gets there                                     |
| -------- | -------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `input`  | A file given to the session.                                                     | An upload (`client.artifacts.upload`, a message file). |
| `output` | A file the agent shared with the person.                                         | The agent's `share_file` tool.                        |

Both are listed, newest first by their last version. A large tool result the harness stores for
its model is a third kind, `record`: readable by id, never listed. The files the agent works on in
its sandbox's `/workspace` are something else: they stay on the sandbox's disk and reach the
person only when the agent shares them. See [Files in the sandbox](#files-in-the-sandbox).

## API

`client.artifacts` wraps `/v1/files`. (`PUT` and `HEAD /v1/files/sha256:…` are a definition's
files, a separate kind; see [Definition files](../reference/runtime-api.md).)

| Method                                                                  | HTTP                                                       | Does                                                                         |
| ----------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `upload(body, { name, sessionId?, contentType?, labels? })`             | `POST /v1/files?name=…`                                | Create an artifact. Its first version is the body.                           |
| `uploadVersion(id, body)`                                               | `POST /v1/files/{id}/versions`                         | Add a version.                                                               |
| `list({ sessionId?, role? })`                                           | `GET /v1/files`                                        | List inputs and outputs, newest first by last version.                       |
| `page({ sessionId?, role?, kind?, labels?, limit?, cursor? })`          | `GET /v1/files?limit=…`                                | Page file metadata, the same order. `limit` defaults to 50, at most 200.    |
| `get(id)`                                                               | `GET /v1/files/{id}`                                   | Metadata and every version.                                                  |
| `download(id, { version?, range? })`                                    | `GET /v1/files/{id}/versions/{v}/content`              | Bytes through the Runtime, with `Range`.                                     |
| `link(id, { version?, expiresIn?, file? })`                             | `POST /v1/files/{id}/links`                            | A credential-free URL, valid at most 15 minutes. A folder's opens its zip, or with `file` that one file. |
| `tree(id, { version? })`                                                | `GET /v1/files/{id}/versions/{v}/tree`                 | A folder's files: path, size, SHA-256 and media type.                        |
| `file(id, path, { version?, range? })`                                  | `GET /v1/files/{id}/versions/{v}/files/{path}`         | One file of a folder.                                                        |
| `diff(id, { version?, from? })`                                         | `GET /v1/files/{id}/versions/{v}/diff`                 | The files added, removed and changed from `from` (default the version before). |
| `zip(id, { version? })`                                                 | `GET /v1/files/{id}/versions/{v}/zip`                  | A folder as a zip.                                                           |
| `delete(id)`                                                            | `DELETE /v1/files/{id}`                                | Delete the artifact, every version and its links.                            |

A version defaults to the latest (`latest` in the path). An upload past the Tenant's per-file
limit or its total stores nothing (`413 limit_exceeded`). Routes and schemas are on
[the Runtime API](../reference/runtime-api.md#files).

Each file has a `role` (`input` or `output`) and, for an output, the `title` the agent gave it.
Each version has its `source` (`upload` or `engine`), and an output's version also the sandbox
`path` it was shared from, the `turnId`, and the `callId` of the `share_file` call.

### Whose files

| Upload with                 | The artifact belongs to                                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `sessionId`                 | The session, as an input. It appears in the session's history as `file.created`. Deleting the session deletes it. |
| No `sessionId`              | The Tenant, for an agent's runtime `files`, until a message names it: the first session given it takes it as an input, and another session is then refused it (`400`). |

Acting for a person,
an upload names one of their sessions, and the lists hold only their sessions' files.

`sessionId` keeps that session's files, and `role` only its inputs or only its outputs:

<!-- doc-test: typescript -->
```ts
import { createClient } from "@nylorun/agents";

const client = await createClient();
await client.artifacts.upload("region,revenue\nemea,120\n", { name: "revenue.csv", sessionId: "ses_01" });

const files = await client.artifacts.list({ sessionId: "ses_01", role: "output" });
for (const file of files) console.log(file.artifactId, file.name, file.title, file.updatedAt);
```

An artifact's `sessionId` names its session. The folder artifact that holds a sandbox's
[disk versions](sandboxes.md#disk-versions) names its sandbox in `sandboxId`, and changes only
through the sandbox's snapshot and versions calls (deleting it here is `409`).

## Files in a message

A message's file parts name artifacts: `{ type: "file", artifactId, version? }`, a version or
the latest. Any file may be sent, within the Tenant's artifact limits at upload. A message has
at most `messageParts` (32) parts, a [Runtime limit](limits.md). The agent's harness decides
how its model sees each file; see [What the model reads](#what-the-model-reads).

```sh
npx nylorun files upload brief.pdf --session <session-id>
npx nylorun sessions send <session-id> "Summarise this brief." --file <file-id>
```

`files upload` prints the new file's id; `--to <id>` adds a version instead.
`sessions send` takes `--file <file>[@<version>]` once per file. `nylorun files` also
has `list` (with `--role input|output`), `get`, `download`, `tree`, `diff`, `zip`, `link`, and `rm`.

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
line in its place. With a sandbox, an input is at its path under `/workspace/inputs`:

```text
[Input /workspace/inputs/brief.pdf (application/pdf) · <fileId> v<n>]
```

Without one, the model reads it again with `read_input`:

```text
[Input "brief.pdf" · <fileId> v<n> · read_input to view]
```

`read_input` (offered only to an agent without a sandbox) and `read_result` take a `fileId` and
a `version` (default the latest). A file the model reads is shown to it; a text file returns in
pages; any other file fails with `file.unsupported`. With a sandbox, `read_result` also takes
`path`, which copies the whole file into the sandbox for a command to use. A custom harness
offers its own tools.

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
  shares come back as A2A artifacts with `url` parts; see [`files/v1`](../a2a/files/v1.md).

| Limit        | Value                                                                                                                                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One file     | `inlineFileBytes` (20 MiB)                                                                                                                                                                                                                                            |
| Request body | The base64 of one such file plus `requestBodyBytes`: about 27.7 MiB at the defaults                                                                                                                                                                                   |
| File by URL  | AG-UI: refused with `400`, and the Runtime fetches nothing. A2A: fetched by the Runtime within `inlineFileBytes` and 60 seconds, never from a private address unless it is in `NYLORUN_A2A_PUSH_ALLOW_HOSTS`; see [`files/v1`](../a2a/files/v1.md#files-into-a-task). |

The message then goes through the session's usual path, and the harness decides how the model
sees each file, as for any message. When the message is refused, the files it stored are
deleted. A retried message (the same AG-UI message id or A2A `messageId`) reuses the files it
stored the first time.

## Files in the sandbox

A session whose agent version runs a sandbox (kind `pod`) works on its sandbox's `/workspace`
disk: a volume its subagents and flows share, which the sandbox tools (`bash`, `read`, `write`,
`edit`, `grep`, `glob`) read and write. It lasts as long as the session (kept across stops), and
nothing on it is a file of the API until the agent shares it:

| Where                        | What it is                                                                              | Read it with                                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `/workspace/inputs`          | The session's inputs, read-only, each at `/workspace/inputs/<name>` (a second file of the same name is `<name> (2).<ext>`). Written before the turn's first sandbox command. | The sandbox tools.                                                                                             |
| The rest of `/workspace`     | The agent's working files, live.                                                        | The sandbox tools; `nylorun sessions exec <id> -- <command>`; or a [disk version](sandboxes.md#disk-versions). |
| A file `share_file` shared   | An output of the session.                                                               | `client.artifacts`                                                                                             |
| A disk version               | A snapshot of `/workspace`, as a version of the sandbox's disk-version folder.          | `client.artifacts` with the `artifactId` from `sandboxes.versions(sessionId)`                                  |

### Sharing files

Our harness gives every agent `share_file` (the core plugin `nylorun-files`, with its `files`
skill):

| Call                                             | Shares                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `share_file { paths: [...], title? }`            | Up to 20 sandbox files, read when the call runs. Needs a sandbox.          |
| `share_file { content, name, title? }`           | Text the agent wrote, as a file named `name`.                              |

Sharing the same path again adds a version to the same output; content of the same name does
the same. Each share is recorded at once (`file.created` or `file.version_created`); nothing is
saved at the end of a turn. A path that is missing or past the Tenant's limits is named in the
result's `notShared`, and the rest are shared.

Since protocol 22 there is no `outputs` folder and no `save_artifact` or `read_artifact`; see
[the migration guide](../upgrading/migration.md).

### Files the agent looks at

When the session has a sandbox, the agent reads its own files with `read`. A text file returns
numbered lines. An image, a PDF, or another file the model reads, known by its extension, comes
back as the file itself, so the agent can look at a chart, a diagram, or a page it rendered:

* **Shown to the model only.** Our harness stores the file as a `record`. `get(id)` returns it,
  but `list` and `page` never do, and it is no file of an A2A task. Share a file for the person
  with `share_file`.
* **Honest failures.** A model that can't read the kind fails with `sandbox.unreadable` before
  anything is stored. A file that doesn't start like its type, or any other binary file, fails
  with `sandbox.binary_file`.
* **A cap per call.** A model call carries at most the 6 newest files from tool results as
  images or documents; older ones in the turn go as a note, and `read_result` shows them
  again. Files a person sends are never capped.

## Large tool results

Our harness stores a remote MCP tool result over 32 KiB (as JSON) as a `record` of the session,
with `source: "engine"`. The tool result records
`{ truncated: true, fileId, version, contentType, size, preview }`, and the model sees the
preview: the first 4 KiB and the last 1 KiB. Images, audio, and blob resources in an MCP result
become records too; a model that reads images also sees the image.

The model reads more with `read_result { fileId, version?, offset?, length? }`, which
returns up to 32 KiB of a text file per call, with `nextOffset` while more remains. Every
agent our harness runs has it, with or without a sandbox. It reaches the session's own files
and the Tenant-wide ones the session's messages named, never another session's.

| Limit                      | Value                                                                         |
| -------------------------- | ----------------------------------------------------------------------------- |
| Result shown inline        | 32 KiB                                                                        |
| Preview of a stored result | First 4 KiB and last 1 KiB                                                    |
| Results of one model step  | 256 KiB shared; past it, a result over 1 KiB is a stub naming its record      |
| `read_result` per call     | 32 KiB                                                                        |
| MCP answer                 | `toolAnswerBytes` (8 MiB); a larger one fails with `mcp.too-large`            |

Records are never listed: `get(id)` and `download(id)` return the whole result, and they count
toward the Tenant's file limits.
When a record cannot be stored, for example because those limits are reached, the preview
stays and `dropped` says why the rest is gone. A stored structured result is not checked against
the tool's output schema.

## Next step

- [Sandboxes](sandboxes.md): A session's `/workspace` disk and its disk versions.
- [Sessions](sessions.md): Send file parts on a turn.
