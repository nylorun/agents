import type { BuiltAgent } from "@nylorun/agents/define";
import type { FilesClient } from "@nylorun/agents";
import type { ImageEditor } from "../interior-design/image-editor.js";

export type ExampleAgent = BuiltAgent & { close?: () => Promise<void> };

export type AgentDependencies = Readonly<{
  provider: string;
  model: string;
  dataRoot: string;
  /** The session's files: uploaded room photos in, redesigned images out. */
  files: FilesClient;
  imageEditor?: ImageEditor;
}>;

export const exampleInstructions =
  "Use tools when they are the most reliable way to answer. Be concise and report tool results.";

