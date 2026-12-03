import { projectAsset } from "@nylorun/runtime/node";
import { loadToolsFromDirectory } from "./load.js";
import { EXAMPLES_ROOT } from "../root.js";

export const TOOLS_CATALOG = projectAsset(
  "agents/shared/tools/catalog",
  EXAMPLES_ROOT,
);

export type ToolsSource = { readonly directory: string };

/**
 * The catalog's code tools, as the tools service (`src/tools/server.ts`) serves them: the MCP
 * server `catalog` (`toolsServer("catalog")`).
 */
export function catalog(source: ToolsSource = { directory: TOOLS_CATALOG }) {
  return loadToolsFromDirectory(source.directory);
}
