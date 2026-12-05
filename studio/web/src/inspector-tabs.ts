/**
 * The tabs beside a session's chat, one per kind of data and the same for agent and workflow
 * sessions (protocol 19): Agent (the version it pinned, and the workspace it runs in), Files (its
 * workspace's files, or its own), Events (what happened) and Usage (what it cost). Each tab but
 * Usage has views; a workflow adds Progress and Iterations to Events. `?inspector=` names the tab
 * and `?view=` its view.
 */

export type InspectorTab = "agent" | "files" | "events" | "usage";
/** The Agent tab's views: the agent version the session pinned, and the workspace it runs in. */
export type AgentTabView = "version" | "workspace";
/** The Files tab's views: its workspace's files (every session's in it), and the session's own. */
export type FilesTabView = "workspace" | "session";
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
 * is Agent (its `declared` view the version, `deployed` the workspace), `environment` is Agent's
 * workspace, `record` and `artifacts` are Files, `tree` and `iterations` are Events' workflow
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
    filesView: "workspace",
    eventsView: defaultEventsView(isWorkflow),
  };
  switch (asked) {
    case "agent":
    case "manifest":
      place.tab = "agent";
      if (view === "workspace" || view === "deployed") place.agentView = "workspace";
      break;
    case "environment":
      place.tab = "agent";
      place.agentView = "workspace";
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
