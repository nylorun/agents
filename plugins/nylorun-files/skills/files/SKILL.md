---
name: files
description: How to hand files to the user and use the files they gave you: sharing, versions, titles, inputs and results too large to show. Load it before you first share a file in a session.
---
# Files in a session

A session has three kinds of file. Only two of them reach the user.

## Inputs: what the user gave you

- With a sandbox, every input is already there, read-only, at /workspace/inputs/<name>. Each turn that brings one says where it is. Read it or run scripts on it there; copy it elsewhere before changing it.
- Without a sandbox, read an input with nylorun__read_input, a page at a time.

## Outputs: what you hand to the user

- The user sees a file only when you share it with nylorun__share_file. Nothing else you write reaches them, wherever you save it.
- Share the finished file, not drafts. Pass several paths in one call when you made several files.
- Give a short title when the name alone doesn't say what it is.
- Sharing the same path again makes a new version of that file: regenerate in place, then share again, rather than inventing a new name.
- Without a sandbox, pass the text as content with a name.
- Never share secrets, credentials, .env files or scratch the user didn't ask for.
- In your reply, name the file you shared. Don't paste its bytes.

## Working files

Everything else on /workspace is your scratch: scripts, raw data, intermediate files. It stays on the sandbox's disk for the session, and nobody but you sees it.

## Results too large to show

A tool result too large to show, or a file a tool returned, is kept for you: the result says truncated: true, with its fileId, its size and a preview. Read more of it with nylorun__read_result only when the preview is not enough. These are not the user's files.
