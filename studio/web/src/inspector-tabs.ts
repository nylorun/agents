/**
 * The tabs beside a session's chat, one per kind of data and the same for agent and workflow
 * sessions (protocol 21): Agent (the version it pinned, and the sandbox it runs on), Files (its
 * sandbox's files, or its own), Events (what happened) and Usage (what it cost). Each tab but
 * Usage has views; a workflow adds Progress and Iterations to Events. `?inspector=` names the tab
 * and `?view=` its view.
 */

export type InspectorTab = "agent" | "files" | "events" | "usage";
/** The Agent tab's views: the agent version the session pinned, and the sandbox it runs on. */
export type AgentTabView = "version" | "sandbox";
/**
 * The Files tab's views: its sandbox's files (its own, its subagents' and its flows'), and the
 * session's own.
 */
export type FilesTabView = "sandbox" | "session";
/**
 * The Events tab's views: the log, a turn's trace, and a workflow's `progress` and
 * `iterations`.
 */
export type EventsTabView = "log" | "trace" | "progress" | "iterations";

export interface InspectorPlace {
  tab: InspectorTab;
  agentView: AgentTabView;
  filesView: FilesTabView;
  eventsView: EventsTabView;
}

/** The Events view a session opens on: a workflow's progress, else the log. */
export function defaultEventsView(isWorkflow: boolean): EventsTabView {
  return isWorkflow ? "progress" : "log";
}

/**
 * Where `?inspector=` and `?view=` put the inspector. The names before keep working: `manifest`
 * is Agent (its `declared` view the version, `deployed` and `workspace` the sandbox), `environment`
 * is Agent's sandbox, `record` and `artifacts` are Files, `tree` and `iterations` are Events' workflow
 * views. Anything else opens Events.
 */
export function inspectorPlace(
  asked: string | null,
  view: string | null,
  isWorkflow: boolean,
): InspectorPlace {
  const place: InspectorPlace = {
    tab: "events",
    agentView: "version",
    filesView: "sandbox",
    eventsView: defaultEventsView(isWorkflow),
  };
  switch (asked) {
    case "agent":
    case "manifest":
      place.tab = "agent";
      if (view === "sandbox" || view === "workspace" || view === "deployed") place.agentView = "sandbox";
      break;
    case "environment":
      place.tab = "agent";
      place.agentView = "sandbox";
      break;
    case "files":
    case "record":
    case "artifacts":
      place.tab = "files";
      if (view === "session") place.filesView = "session";
      break;
    case "usage":
      place.tab = "usage";
      break;
    case "tree":
      if (isWorkflow) place.eventsView = "progress";
      break;
    case "iterations":
      if (isWorkflow) place.eventsView = "iterations";
      break;
    default:
      if (view === "log" || view === "trace" || (isWorkflow && (view === "progress" || view === "iterations")))
        place.eventsView = view;
  }
  return place;
}
