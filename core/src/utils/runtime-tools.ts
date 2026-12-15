/**
 * Our engine's tool that shares a sandbox file, or inline text, with the user as an output of
 * the session (protocol 22; `save_artifact` before). It runs in our harness (`@nylorun/harness`).
 */
export const SHARE_FILE_TOOL = "share_file";
/**
 * Our engine's tool that reads a record of the session in pages: a tool result too large to show,
 * a file a tool returned. It runs in our harness, which also names it in a spilled tool result's
 * stub and in a record's reference line.
 */
export const READ_RESULT_TOOL = "read_result";
/**
 * Our engine's tool that reads an input of the session in pages, for an agent without a computer:
 * with one, the inputs are in the sandbox at `/workspace/inputs`.
 */
export const READ_INPUT_TOOL = "read_input";
/** Where our engine puts a session's inputs in its sandbox, read-only. */
export const INPUTS_MOUNT = "/workspace/inputs";
