import type { LiveEvent } from "@nylorun/agents/client";
import { pluginText, type PluginLabel } from "./manifest/model.ts";

/** Studio row: Runtime LiveEvent plus delivery provenance. */
export type StudioEvent = LiveEvent &
  Readonly<{
    /** History `/items` load vs live SSE `/events` observation. */
    committed: boolean;
  }>;

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value !== "" ? value : fallback;
}

function compact(value: unknown): string {
  if (typeof value === "string")
    return value.length > 140 ? `${value.slice(0, 137)}…` : value;
  try {
    const result = JSON.stringify(value);
    if (result === undefined) return "—";
    return result.length > 140 ? `${result.slice(0, 137)}…` : result;
  } catch {
    return "Result is not serializable.";
  }
}

const LABELS: Readonly<Record<string, string>> = {
  "message.user": "Message",
  "command.cancel": "Cancel",
  "interaction.requested": "Interaction requested",
  "interaction.answered": "Interaction answered",
  "turn.started": "Turn started",
  "turn.resumed": "Turn resumed",
  "turn.completed": "Turn completed",
  "turn.waiting": "Turn waiting",
  "turn.uncertain": "Turn uncertain",
  "turn.failed": "Turn failed",
  "turn.cancelled": "Turn cancelled",
  "turn.runnable": "Turn runnable",
  "tool.started": "Tool started",
  "tool.completed": "Tool completed",
  "subagent.started": "Subagent started",
  "subagent.completed": "Subagent completed",
  "flow.stage_started": "Stage started",
  "flow.stage_completed": "Stage completed",
  "node.failed": "Stage failed",
  "flow.stage_session_opened": "Stage session opened",
  "switch.selected": "Switch selected",
  "map.items": "Map items",
  "flow.loop_started": "Loop started",
  "loop.waiting": "Loop waiting",
  "flow.loop_verified": "Loop verified",
  "mcp.discovered": "MCP servers",
  "plan.updated": "Plan",
  "sandbox.starting": "Sandbox starting",
  "sandbox.running": "Sandbox running",
  "sandbox.stopped": "Sandbox stopped",
  "sandbox.command_completed": "Sandbox command",
  "file.created": "File created",
  "file.version_created": "File version",
  "file.deleted": "File deleted",
  "workspace.attached": "Workspace attached",
  "session.model_changed": "Model changed",
};

/** The agent used as a tool that an event belongs to; undefined for the session's root agent. */
export function agentOf(
  payload: unknown,
): Readonly<{ id: string; path: string; delegationId?: string }> | undefined {
  const agent = record(record(payload).agent);
  return typeof agent.id === "string" && typeof agent.path === "string"
    ? {
        id: agent.id,
        path: agent.path,
        ...(typeof agent.delegationId === "string"
          ? { delegationId: agent.delegationId }
          : {}),
      }
    : undefined;
}

/**
 * The tool a `tool.completed` payload or tool call row ran, by its identity (protocol 15): an MCP
 * tool is `server / tool`, the server's own name for it, with ` (as toolName)` when the model
 * called it by another name; any other tool is the name the model called it by (`toolName`).
 */
export function toolName(payload: Readonly<Record<string, unknown>>): string {
  const called = text(payload.toolName, "tool");
  const { kind, server, tool } = payload;
  if (kind !== "mcp" || typeof server !== "string" || server === "" || typeof tool !== "string" || tool === "")
    return called;
  const identity = `${server} / ${tool}`;
  return typeof payload.toolName === "string" && payload.toolName !== "" && payload.toolName !== tool
    ? `${identity} (as ${payload.toolName})`
    : identity;
}

/** Names the tool a `tool.completed` event is for: `Tool · name` (see `toolName`), with its agent. */
export function toolLabel(payload: Readonly<Record<string, unknown>>): string {
  const agent = agentOf(payload);
  const owner = agent ? `${agent.id} › ` : "";
  return `${owner}Tool · ${toolName(payload)}`;
}

/** How Studio names where a tool call ran (`kind`): an MCP server, an HTTP tool, the sandbox, or the harness itself. */
const TOOL_KINDS: Readonly<Record<string, string>> = {
  mcp: "MCP",
  http: "HTTP",
  sandbox: "Sandbox",
  harness: "Harness",
};

/**
 * What a tool call is traced to, from a `tool.completed` payload or a tool call row: where it
 * ran (`kind`, as Studio names it), its MCP server or HTTP host, the skill it ran, and the
 * plugin that brought that server or skill.
 */
export type ToolTrace = Readonly<{
  kind?: string;
  server?: string;
  skill?: string;
  plugin?: PluginLabel;
}>;

/** A `{ name, version? }` plugin label, or undefined for anything else (and for `null`). */
export function pluginLabel(value: unknown): PluginLabel | undefined {
  const plugin = record(value);
  if (typeof plugin.name !== "string" || plugin.name === "") return undefined;
  return typeof plugin.version === "string"
    ? { name: plugin.name, version: plugin.version }
    : { name: plugin.name };
}

export function toolTrace(payload: unknown): ToolTrace {
  const call = record(payload);
  const kind = typeof call.kind === "string" ? (TOOL_KINDS[call.kind] ?? call.kind) : undefined;
  const plugin = pluginLabel(call.plugin);
  return {
    ...(kind ? { kind } : {}),
    ...(typeof call.server === "string" && call.server !== "" ? { server: call.server } : {}),
    ...(typeof call.skill === "string" && call.skill !== "" ? { skill: call.skill } : {}),
    ...(plugin ? { plugin } : {}),
  };
}

/** A trace as one line: `MCP docs, skill pdf, plugin acme 1.2.0`; empty when nothing is known. */
export function toolTraceText(trace: ToolTrace): string {
  const where =
    trace.kind && trace.server ? `${trace.kind} ${trace.server}` : (trace.kind ?? trace.server);
  return [
    where,
    trace.skill ? `skill ${trace.skill}` : undefined,
    trace.plugin ? `plugin ${pluginText(trace.plugin)}` : undefined,
  ]
    .filter(Boolean)
    .join(", ");
}

export function eventLabel(event: Pick<LiveEvent, "type">): string {
  return LABELS[event.type] ?? event.type.replaceAll(".", " ");
}

export function eventSummary(event: Pick<LiveEvent, "type" | "payload">): string {
  const payload = record(event.payload);
  switch (event.type) {
    case "message.user": {
      if (!Array.isArray(payload.parts)) return compact(payload.content);
      const parts = payload.parts.map(record);
      const text = parts
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text as string)
        .join(" ");
      const files = parts.filter((part) => part.type === "file").length;
      const count = files === 0 ? "" : `${files} ${files === 1 ? "file" : "files"}`;
      return [text ? compact(text) : "", count].filter(Boolean).join(" · ") || "—";
    }
    case "command.cancel":
      return text(payload.reason, "Cancel requested.");
    case "interaction.answered":
      return payload.kind === "approval"
        ? payload.approved === true
          ? "Approved."
          : "Denied."
        : compact(payload.value);
    case "interaction.requested":
      return text(record(payload.interaction).prompt, text(payload.toolName, "Waiting on a person."));
    case "turn.started":
      return "Turn started.";
    case "turn.resumed":
      return "Turn resumed.";
    case "tool.started":
      return `${toolLabel(payload)} started`;
    case "turn.completed":
      return compact(payload.output);
    case "turn.failed":
      return text(payload.message, "The turn failed.");
    case "turn.cancelled":
      return text(payload.reason, "Turn cancelled.");
    case "turn.waiting":
    case "turn.runnable":
      return compact(payload.waits ?? payload);
    case "tool.completed": {
      const trace = toolTraceText(toolTrace(payload));
      return `${toolLabel(payload)}${trace ? ` (${trace})` : ""}: ${compact(
        payload.error ?? payload.output,
      )}`;
    }
    case "subagent.started":
      return `${agentOf(payload)?.id ?? "agent"}: ${compact(payload.task)}`;
    case "subagent.completed": {
      const outcome = record(payload.outcome);
      const status = text(payload.status, "settled");
      return `${agentOf(payload)?.id ?? "agent"} ${status}: ${compact(
        outcome.kind === "completed" ? outcome.output : (outcome.message ?? outcome),
      )}`;
    }
    case "turn.uncertain":
      return text(
        payload.message,
        text(payload.effectId, "A call's outcome was lost."),
      );
    case "flow.stage_started":
      return `${text(payload.path, "node")} · ${text(payload.kind, "started")}`;
    case "flow.stage_completed":
      return `${text(payload.path, "node")} completed`;
    case "node.failed": {
      const error = record(payload.error);
      return `${text(payload.path, "node")}: ${text(error.message, text(error.code, "failed"))}`;
    }
    case "flow.stage_session_opened":
      return `${text(payload.path, "node")} → ${text(payload.sessionId, "session")}`;
    case "switch.selected":
      return `${text(payload.path, "switch")} → ${text(payload.case, "case")}`;
    case "map.items":
      return `${text(payload.path, "map")}: ${String(payload.count ?? 0)} items`;
    case "flow.loop_started":
      return `${text(payload.path, "loop")} #${String(payload.n ?? "?")}`;
    case "loop.waiting":
      return `${text(payload.path, "loop")} #${String(payload.n ?? "?")} waiting`;
    case "flow.loop_verified":
      return `${text(payload.path, "loop")} #${String(payload.n ?? "?")}: ${
        payload.pass === true ? "pass" : "fail"
      }${typeof payload.feedback === "string" ? ` — ${payload.feedback}` : ""}`;
    case "mcp.discovered": {
      const servers = Array.isArray(payload.servers) ? payload.servers.map(record) : [];
      if (servers.length === 0) return "No MCP servers.";
      return servers
        .map((server) => {
          const plugin = pluginLabel(server.plugin);
          const name = `${text(server.serverName, "server")}${
            plugin ? ` (plugin ${pluginText(plugin)})` : ""
          }`;
          if (server.outcome === "connected") {
            const tools = Number(server.tools ?? 0);
            return `${name}: ${tools} tool${tools === 1 ? "" : "s"}`;
          }
          return `${name} ${text(server.outcome, "failed")}: ${text(server.message, "no tools")}`;
        })
        .join(" · ");
    }
    case "plan.updated": {
      // The agent's whole plan (`update_plan`): how far it is, and the step under way.
      const steps = Array.isArray(payload.steps) ? payload.steps.map(record) : [];
      if (steps.length === 0) return "No steps.";
      const done = steps.filter((step) => step.state === "done").length;
      const current = steps.find((step) => step.state === "active" || step.state === "blocked");
      return `${done}/${steps.length} done${
        current ? ` · ${text(current.state, "active")}: ${compact(text(current.label, "step"))}` : ""
      }`;
    }
    default:
      return compact(event.payload);
  }
}

export function mergeStudioEvents(
  current: readonly StudioEvent[],
  incoming: readonly StudioEvent[],
): readonly StudioEvent[] {
  const byId = new Map(current.map((event) => [event.eventId, event]));
  for (const event of incoming) {
    const prior = byId.get(event.eventId);
    byId.set(event.eventId, {
      ...event,
      committed: event.committed || prior?.committed === true,
    });
  }
  return [...byId.values()].sort((a, b) =>
    a.time === b.time
      ? a.cursor.localeCompare(b.cursor)
      : a.time < b.time
        ? 1
        : -1,
  );
}
