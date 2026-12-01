/**
 * `@nylorun/core/engine`: what our engine adds to an agent (protocol 15), in one place
 * the compiler, the harness and the SDK share: the text blocks by name and version, the
 * definitions of our engine's own tools, the MCP tools' naming and deferral, the projection of
 * both for one agent, the Runtime's own tools (the `nylorun` server) and the rules and wording of
 * those it serves for a person (the plan, a question, an app to connect), and `previewTurn`.
 */
export * from "./names.js";
export * from "./blocks.js";
export * from "./features.js";
export * from "./tools.js";
export * from "./mcp.js";
export * from "./projection.js";
export * from "./runtime-server.js";
export * from "./plan.js";
export * from "./interactions.js";
export * from "./preview.js";
export * from "./explain.js";
export * from "../plugins/index.js";
