/**
 * `@nylorun/agents/studio-embed`: the contract between Studio and an app that embeds it in an
 * iframe. Studio's web app and the apps that embed it import it from here,
 * because Studio may not depend on `@nylorun/core` directly.
 *
 * No Node-only module is imported here or below.
 */
export {
  STUDIO_EMBED_MESSAGE_TYPE,
  STUDIO_EMBED_PROTOCOLS,
  StudioEmbedMessageSchema,
  StudioLoginTokenRequestSchema,
  StudioLoginTokenResponseSchema,
  StudioSessionRequestSchema,
  StudioSessionResponseSchema,
  StudioThemeSchema,
  isFrameAncestor,
  parseFrameAncestors,
} from "@nylorun/core/contracts";
export type {
  StudioEmbedKind,
  StudioEmbedMessage,
  StudioLoginTokenRequest,
  StudioLoginTokenResponse,
  StudioSessionRequest,
  StudioSessionResponse,
  StudioTheme,
} from "@nylorun/core/contracts";

/** A page of Studio's (protocol 19) that holds a list. */
export type StudioListPage = "sessions" | "agents" | "workspaces" | "tenant" | "artifacts";

/**
 * A place in Studio an embedder can open (`init.route`, `navigate`): a session's page, an agent's,
 * a workspace, or one of the lists. Omitted, the Tenant's home (its sessions). Studio opens a
 * workspace as its sessions list filtered on it, and the `workspaces` list as the sessions in kept
 * workspaces.
 */
export type StudioPlace =
  | { readonly session: string }
  | { readonly agent: string }
  | { readonly workspace: string }
  | { readonly page: StudioListPage };

/**
 * The Studio route of `place` in `tenant`'s dashboard, each id or name one percent-encoded
 * segment: `/tenants/<tenant>/sessions/<id>`, `/agents/<name>`, `/workspaces/<id>`, or a list.
 * What `init.route` and `navigate` take.
 */
export function studioRoute(tenant: string, place?: StudioPlace): string {
  const base = `/tenants/${encodeURIComponent(tenant)}`;
  if (place === undefined) return base;
  if ("session" in place) return `${base}/sessions/${encodeURIComponent(place.session)}`;
  if ("agent" in place) return `${base}/agents/${encodeURIComponent(place.agent)}`;
  if ("workspace" in place) return `${base}/workspaces/${encodeURIComponent(place.workspace)}`;
  return `${base}/${place.page}`;
}
