import type {
  AgentEventExportPage,
  AgentEventType,
  ArtifactKind,
  ArtifactPage,
  ModelCallExportPage,
  TurnEndsExport,
  ModelCallsPage,
  ToolCallsPage,
  SessionManifestView,
  SessionListItem,
  SessionUsageTotals,
  LiveEvent,
} from "@nylorun/core/contracts";
import type { TurnRow } from "../store/types.js";

export type ReadAccess = {
  owner?: string;
  /** The workspaces whose sessions it reaches (ids and `p/*` prefixes); undefined: every one. */
  agents?: readonly string[];
  /**
   * A token caller: the agents whose sessions it reaches, by name (undefined: every one); and it
   * reaches sessions in workspaces whose owner guard was `owner` when they opened.
   */
  token?: { names?: readonly string[] };
};
/**
 * A session list row as the store reads it: the sessions route adds its agent version, workspace
 * and metadata (`sessionPageView`).
 */
export type SessionRow = Omit<SessionListItem, "agent" | "workspace" | "metadata"> & { agentId: string };
export type SessionRowPage = { sessions: SessionRow[]; nextCursor: string | null };
export type SessionFilters = {
  agentId?: string;
  status?: SessionListItem["status"];
  /** Sessions that pinned a version of this agent manifest. */
  manifest?: string;
  ownerUserId?: string;
  /** Sessions in this workspace (protocol 19). */
  workspaceId?: string;
  /** Sessions with every pair of this metadata (protocol 19). */
  metadata?: Record<string, string>;
};
export type PageOptions = { limit: number; cursor?: string };
/** A page of the turn change feed: rows in the order they changed, and where to read on. */
export type TurnChangeRows = { turns: TurnRow[]; cursor: string; hasMore: boolean };
export type ArtifactFilters = {
  sessionId?: string;
  /** Artifacts in this workspace (protocol 19). */
  workspaceId?: string;
  kind?: ArtifactKind;
  labels: Record<string, string>;
};
/** Public projections only. No execution-state methods or mutable transactions. */
export interface ReadStore {
  artifacts(filters: ArtifactFilters, page: PageOptions, access: ReadAccess): Promise<ArtifactPage>;
  sessions(filters: SessionFilters, page: PageOptions, access: ReadAccess): Promise<SessionRowPage>;
  manifest(id: string, access: ReadAccess): Promise<SessionManifestView>;
  usage(id: string, turnId: string | undefined, access: ReadAccess): Promise<SessionUsageTotals>;
  modelCalls(
    id: string,
    turnId: string | undefined,
    page: PageOptions,
    access: ReadAccess,
  ): Promise<ModelCallsPage>;
  exportModel(after: string | undefined, limit: number): Promise<ModelCallExportPage>;
  /**
   * Every Agent's events in safe transaction order: none that commits later sorts before one
   * already read, so a reader keeping `next` never misses one. `types` keeps only those.
   */
  exportAgentEvents(
    after: string | undefined,
    types: readonly AgentEventType[] | undefined,
    limit: number,
  ): Promise<AgentEventExportPage>;
  /** The Tenant's turn ends in safe transaction order (`store/postgres/turn-ends.ts`). */
  exportTurnEnds(after: string | undefined, limit: number): Promise<TurnEndsExport>;
  /** A session's tool calls, from the effect journal, in the order they were first sent. */
  toolCalls(
    id: string,
    turnId: string | undefined,
    page: PageOptions,
    access: ReadAccess,
  ): Promise<ToolCallsPage>;
  /**
   * One turn's events, in log order: the session's rows whose `turnId` is `turnId`. Empty
   * for a turn the session never had.
   */
  turnEvents(id: string, turnId: string, access: ReadAccess): Promise<LiveEvent[]>;
  /**
   * The turn index's change feed (Host feature `turns`): the turns `access` reaches (of one
   * session with `sessionId`), in the order their transactions changed them, after `changedAfter`
   * (a cursor it returned). Only changes below every transaction still running are read, so a
   * change committed later never lands behind the cursor.
   */
  turnChanges(
    filters: { sessionId?: string },
    page: { limit: number; changedAfter?: string },
    access: ReadAccess,
  ): Promise<TurnChangeRows>;
  close(): Promise<void>;
}
