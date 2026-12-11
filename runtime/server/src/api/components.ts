/**
 * Named schemas of the OpenAPI document: each becomes `#/components/schemas/<id>`, referenced
 * wherever a route uses it. Named with Zod's own `.meta({ id })`, which works on the contracts'
 * schemas whenever they were created; made once per process, since ids are unique in Zod's
 * global registry.
 */
import { z } from "zod";
import {
  PutSessionRequestSchema,
  SessionViewSchema,
  ListSessionsResponseSchema,
  SessionPageSchema,
  DeleteSessionsResponseSchema,
  PutWorkspaceRequestSchema,
  PatchWorkspaceRequestSchema,
  WorkspaceViewSchema,
  ListWorkspacesResponseSchema,
  WorkspacePageSchema,
  DeleteWorkspaceResponseSchema,
  MeResponseSchema,
  ResetTenantRequestSchema,
  CredentialCoverageRequestSchema,
  CredentialCoverageSchema,
  ListWorkspaceEventsResponseSchema,
  WorkspaceEventsExportSchema,
  TurnEndsExportSchema,
  TenantStatusSchema,
  McpPreviewRequestSchema,
  PutSessionModelRequestSchema,
  PutSessionAgentRequestSchema,
  SessionModelViewSchema,
  QueuedResponseSchema,
  MemoryVersionDetailSchema,
  TenantAuditPageSchema,
  TenantEventSchema,
  StudioSignInRequestSchema,
  AgentManifestV8Schema,
  EnvironmentSecretSlotsSchema,
  DeleteAgentManifestResponseSchema,
  AgentManifestPlanSchema,
  AgentManifestVersionsSchema,
  AgentManifestViewSchema,
  ListAgentManifestsResponseSchema,
  PutAgentManifestRequestSchema,
  PutAgentFolderRequestSchema,
  AgentManifestSourceSchema,
  AgentManifestSourceDiffSchema,
  PutAgentSecretValueRequestSchema,
  SaveAgentManifestResponseSchema,
  SessionListItemSchema,
  ModelCallSchema,
  SessionManifestViewSchema,
  HistoryPageSchema,
  SessionUsageTotalsSchema,
  ModelCallsPageSchema,
  ModelCallExportPageSchema,
  AgentEventExportPageSchema,
  ToolCallSchema,
  ToolCallsPageSchema,
  TurnTraceSchema,
  TurnChangesPageSchema,
  TurnSummarySchema,
  JwksSchema,
  SigningKeyListSchema,
  SigningKeyViewSchema,
  RotateSigningKeysRequestSchema,
  RevokeSigningKeyRequestSchema,
  ResetTenantResponseSchema,
  SeedTenantConfigRequestSchema,
  SeedTenantConfigResponseSchema,
  HostModelCatalogSchema,
  TenantSandboxViewSchema,
  ModelUsageTotalsSchema,
  ModelBudgetsSchema,
  PutModelBudgetsRequestSchema,
  ToolPolicySchema,
  PutToolPolicyRequestSchema,
  PutModelInputsRequestSchema,
  ModelInputsViewSchema,
  PutTenantEnvironmentsRequestSchema,
  HostModelTestSchema,
  ListProvidersResponseSchema,
  HostModelViewSchema,
  PutHostModelRequestSchema,
  SelectHostModelRequestSchema,
  PutAgentSecretRequestSchema,
  AgentSecretViewSchema,
  ListAgentSecretsResponseSchema,
  McpPreviewSchema,
  DeletedResponseSchema,
  LiveEventSchema,
  SessionItemsResponseSchema,
  StreamClosedFrameSchema,
  AcceptedResponseSchema,
  SandboxToolOutcomeSchema,
  AgentSnapshotSchema,
  RestoreAgentRequestSchema,
  AgentRestoreSchema,
  AgentDiskVersionsSchema,
  DeleteSessionResponseSchema,
  ArtifactViewSchema,
  ArtifactListItemSchema,
  ArtifactPageSchema,
  ArtifactVersionViewSchema,
  ListArtifactsResponseSchema,
  UploadArtifactResponseSchema,
  DefinitionFileViewSchema,
  DeleteArtifactResponseSchema,
  CreateArtifactLinkRequestSchema,
  ArtifactLinkSchema,
  PutTenantArtifactsRequestSchema,
  PutTenantSkillsRequestSchema,
  PutTenantLimitsRequestSchema,
  TenantLimitsViewSchema,
  TenantArtifactsViewSchema,
  TenantSkillsViewSchema,
  ArtifactTreeSchema,
  ArtifactDiffSchema,
  SessionCommandSchema,
  ListOperatorKeysResponseSchema,
  PutOperatorKeyResponseSchema,
  DeleteOperatorKeyResponseSchema,
  OperatorKeySchema,
  ProtocolRejectedResponseSchema,
  RejectedResponseSchema,
  EVENT_SCHEMAS,
  EVENT_TYPES,
  type EventType,
} from "@nylorun/core/contracts";

function named<T extends z.ZodType>(id: string, schema: T): T {
  return schema.meta({ id }) as T;
}

export const Rejected = named("Rejected", RejectedResponseSchema);
export const ProtocolRejected = named("ProtocolRejected", ProtocolRejectedResponseSchema);
export const OperatorKey = named("OperatorKey", OperatorKeySchema);
export const ListOperatorKeysResponse = named(
  "ListOperatorKeysResponse",
  ListOperatorKeysResponseSchema,
);
export const PutOperatorKeyResponse = named("PutOperatorKeyResponse", PutOperatorKeyResponseSchema);
export const DeleteOperatorKeyResponse = named(
  "DeleteOperatorKeyResponse",
  DeleteOperatorKeyResponseSchema,
);

export const SandboxToolOutcome = named("SandboxToolOutcome", SandboxToolOutcomeSchema);
export const EnvironmentSecretSlots = named("EnvironmentSecretSlots", EnvironmentSecretSlotsSchema);
export const AgentManifest = named("AgentManifest", AgentManifestV8Schema);
export const PutAgentManifestRequest = named("PutAgentManifestRequest", PutAgentManifestRequestSchema);
export const PutAgentFolderRequest = named("PutAgentFolderRequest", PutAgentFolderRequestSchema);
export const AgentManifestSource = named("AgentManifestSource", AgentManifestSourceSchema);
export const AgentManifestSourceDiff = named("AgentManifestSourceDiff", AgentManifestSourceDiffSchema);
export const AgentManifestView = named("AgentManifestView", AgentManifestViewSchema);
export const AgentManifestPlan = named("AgentManifestPlan", AgentManifestPlanSchema);
export const SaveAgentManifestResponse = named("SaveAgentManifestResponse", SaveAgentManifestResponseSchema);
export const ListAgentManifestsResponse = named("ListAgentManifestsResponse", ListAgentManifestsResponseSchema);
export const AgentManifestVersions = named("AgentManifestVersions", AgentManifestVersionsSchema);
export const DeleteAgentManifestResponse = named("DeleteAgentManifestResponse", DeleteAgentManifestResponseSchema);
export const PutAgentSecretValueRequest = named("PutAgentSecretValueRequest", PutAgentSecretValueRequestSchema);
export const AgentSnapshot = named("AgentSnapshot", AgentSnapshotSchema);
export const RestoreAgentRequest = named("RestoreAgentRequest", RestoreAgentRequestSchema);
export const AgentRestore = named("AgentRestore", AgentRestoreSchema);
export const AgentDiskVersions = named("AgentDiskVersions", AgentDiskVersionsSchema);
export const DeleteSessionResponse = named("DeleteSessionResponse", DeleteSessionResponseSchema);
export const AgentEventExportPage = named("AgentEventExportPage", AgentEventExportPageSchema);
export const ArtifactVersionView = named("ArtifactVersionView", ArtifactVersionViewSchema);
export const ArtifactView = named("ArtifactView", ArtifactViewSchema);
export const ArtifactListItem = named("ArtifactListItem", ArtifactListItemSchema);
export const ArtifactPage = named(
  "ArtifactPage",
  ArtifactPageSchema.extend({ artifacts: z.array(ArtifactListItem) }),
);
export const ListArtifactsResponse = named("ListArtifactsResponse", ListArtifactsResponseSchema);
export const UploadArtifactResponse = named("UploadArtifactResponse", UploadArtifactResponseSchema);
export const DefinitionFileView = named("DefinitionFileView", DefinitionFileViewSchema);
export const DeleteArtifactResponse = named("DeleteArtifactResponse", DeleteArtifactResponseSchema);
export const CreateArtifactLinkRequest = named(
  "CreateArtifactLinkRequest",
  CreateArtifactLinkRequestSchema,
);
export const ArtifactLink = named("ArtifactLink", ArtifactLinkSchema);
export const PutTenantArtifactsRequest = named(
  "PutTenantArtifactsRequest",
  PutTenantArtifactsRequestSchema,
);
export const TenantArtifactsView = named("TenantArtifactsView", TenantArtifactsViewSchema);
export const PutTenantSkillsRequest = named("PutTenantSkillsRequest", PutTenantSkillsRequestSchema);
export const TenantSkillsView = named("TenantSkillsView", TenantSkillsViewSchema);
export const PutTenantLimitsRequest = named("PutTenantLimitsRequest", PutTenantLimitsRequestSchema);
export const TenantLimitsView = named("TenantLimitsView", TenantLimitsViewSchema);
export const ArtifactTree = named("ArtifactTree", ArtifactTreeSchema);
export const ArtifactDiff = named("ArtifactDiff", ArtifactDiffSchema);
export const SessionCommand = named("SessionCommand", SessionCommandSchema);
export const AcceptedResponse = named("AcceptedResponse", AcceptedResponseSchema);
export const QueuedResponse = named("QueuedResponse", QueuedResponseSchema);
export const MemoryVersionDetail = named("MemoryVersionDetail", MemoryVersionDetailSchema);
export const PutSessionModelRequest = named("PutSessionModelRequest", PutSessionModelRequestSchema);
export const PutSessionAgentRequest = named("PutSessionAgentRequest", PutSessionAgentRequestSchema);
export const SessionModelView = named("SessionModelView", SessionModelViewSchema);
export const LiveEvent = named("LiveEvent", LiveEventSchema);

/** `environment.state` → `EnvironmentStateEvent`. */
export function eventComponentName(type: EventType): string {
  return `${type
    .split(/[._]/)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("")}Event`;
}
/** The event catalog as components: one per event type, and `SessionEvent`, their union. */
export const SessionEvent = named(
  "SessionEvent",
  z.discriminatedUnion(
    "type",
    EVENT_TYPES.map((type) => named(eventComponentName(type), EVENT_SCHEMAS[type])) as [
      (typeof EVENT_SCHEMAS)[EventType],
      ...(typeof EVENT_SCHEMAS)[EventType][],
    ]
  )
);
export const SessionItemsResponse = named(
  "SessionItemsResponse",
  SessionItemsResponseSchema.extend({ items: z.array(SessionEvent) })
);
export const StreamClosedFrame = named("StreamClosedFrame", StreamClosedFrameSchema);

export const ResetTenantResponse = named("ResetTenantResponse", ResetTenantResponseSchema);
export const SeedTenantConfigRequest = named("SeedTenantConfigRequest", SeedTenantConfigRequestSchema);
export const SeedTenantConfigResponse = named("SeedTenantConfigResponse", SeedTenantConfigResponseSchema);
export const HostModelCatalog = named("HostModelCatalog", HostModelCatalogSchema);
export const TenantSandboxView = named("TenantSandboxView", TenantSandboxViewSchema);
export const ModelUsageTotals = named("ModelUsageTotals", ModelUsageTotalsSchema);
export const ModelBudgets = named("ModelBudgets", ModelBudgetsSchema);
export const PutModelBudgetsRequest = named("PutModelBudgetsRequest", PutModelBudgetsRequestSchema);
export const ToolPolicy = named("ToolPolicy", ToolPolicySchema);
export const PutToolPolicyRequest = named("PutToolPolicyRequest", PutToolPolicyRequestSchema);
export const PutModelInputsRequest = named("PutModelInputsRequest", PutModelInputsRequestSchema);
export const ModelInputsView = named("ModelInputsView", ModelInputsViewSchema);
export const PutTenantEnvironmentsRequest = named("PutTenantEnvironmentsRequest", PutTenantEnvironmentsRequestSchema);
export const ListProvidersResponse = named("ListProvidersResponse", ListProvidersResponseSchema);
export const HostModelTest = named("HostModelTest", HostModelTestSchema);
export const HostModelView = named("HostModelView", HostModelViewSchema);
export const PutHostModelRequest = named("PutHostModelRequest", PutHostModelRequestSchema);
export const SelectHostModelRequest = named("SelectHostModelRequest", SelectHostModelRequestSchema);
export const PutAgentSecretRequest = named("PutAgentSecretRequest", PutAgentSecretRequestSchema);
export const AgentSecretView = named("AgentSecretView", AgentSecretViewSchema);
export const ListAgentSecretsResponse = named(
  "ListAgentSecretsResponse",
  ListAgentSecretsResponseSchema,
);
export const DeletedResponse = named("DeletedResponse", DeletedResponseSchema);
export const McpPreview = named("McpPreview", McpPreviewSchema);

export const Jwks = named("Jwks", JwksSchema);
export const SigningKeyList = named("SigningKeyList", SigningKeyListSchema);
export const SigningKeyView = named("SigningKeyView", SigningKeyViewSchema);
export const RotateSigningKeysRequest = named("RotateSigningKeysRequest", RotateSigningKeysRequestSchema);
export const RevokeSigningKeyRequest = named("RevokeSigningKeyRequest", RevokeSigningKeyRequestSchema);
export const ModelCall = named("ModelCall", ModelCallSchema);
export const SessionManifestView = named("SessionManifestView", SessionManifestViewSchema);
export const HistoryPage = named("HistoryPage", HistoryPageSchema.extend({ items: z.array(SessionEvent) }));
export const SessionUsageTotals = named("SessionUsageTotals", SessionUsageTotalsSchema);
export const ModelCallsPage = named("ModelCallsPage", ModelCallsPageSchema.extend({ calls: z.array(ModelCall) }));
export const ModelCallExportPage = named("ModelCallExportPage", ModelCallExportPageSchema.extend({ calls: z.array(ModelCall) }));
export const ToolCall = named("ToolCall", ToolCallSchema);
export const ToolCallsPage = named("ToolCallsPage", ToolCallsPageSchema.extend({ calls: z.array(ToolCall) }));
export const TurnTrace = named("TurnTrace", TurnTraceSchema);
export const TurnSummary = named("TurnSummary", TurnSummarySchema);
export const TurnChangesPage = named(
  "TurnChangesPage",
  TurnChangesPageSchema.extend({ turns: z.array(TurnSummary) }),
);
export const TenantEvent = named("TenantEvent", TenantEventSchema);
export const TenantAuditPage = named("TenantAuditPage", TenantAuditPageSchema.extend({ events: z.array(TenantEvent) }));
export const StudioSignInRequest = named("StudioSignInRequest", StudioSignInRequestSchema);

// Hosted Tenants (`/v1/tenants`)
const HostedTenantSchema = z
  .object({
    id: z.string().meta({ description: "The Tenant's id: `tn_` and 26 Crockford characters" }),
    name: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    schemaVersion: z.number().int(),
    turnsRefused: z.string().nullable().meta({
      description: "Why the Tenant starts no new turn, as the Host said (`PATCH /v1/tenants/{tenantId}`); null while it may",
    }),
  })
  .strict();
export const HostedTenant = named("HostedTenant", HostedTenantSchema);
export const UpdateTenantRequest = named(
  "UpdateTenantRequest",
  z
    .object({
      turnsRefused: z.string().min(1).max(500).nullable().meta({
        description:
          "Refuse the Tenant new turns, saying why (its clients read it), or `null` to allow them again. A turn that runs ends as it would",
      }),
    })
    .strict(),
);
export const ListTenantsResponse = named(
  "ListTenantsResponse",
  z.object({ tenants: z.array(HostedTenant) }).strict(),
);
export const CreateTenantRequest = named(
  "CreateTenantRequest",
  z
    .object({
      id: z.string().optional().meta({ description: "The new Tenant's id. Default: a new one" }),
      name: z.string().min(1).max(200),
    })
    .strict(),
);
export const CreateTenantResponse = named(
  "CreateTenantResponse",
  z
    .object({
      tenant: HostedTenant,
      keys: z
        .object({
          management: z.string().meta({ description: "Its management key (`owner`), shown this once" }),
          application: z.string().meta({ description: "Its application key (`backend`), shown this once" }),
        })
        .strict(),
    })
    .strict(),
);
export const DeleteTenantResponse = named(
  "DeleteTenantResponse",
  z.object({ id: z.string(), deleted: z.literal(true) }).strict(),
);

// --- Protocol 19: agents as definitions, workspaces, sessions pinned to a version ----------
export const PutSessionRequest = named("PutSessionRequest", PutSessionRequestSchema);
export const SessionView = named("SessionView", SessionViewSchema);
export const ListSessionsResponse = named("ListSessionsResponse", ListSessionsResponseSchema);
export const SessionPage = named("SessionPage", SessionPageSchema);
export const DeleteSessionsResponse = named("DeleteSessionsResponse", DeleteSessionsResponseSchema);
export const PutWorkspaceRequest = named("PutWorkspaceRequest", PutWorkspaceRequestSchema);
export const PatchWorkspaceRequest = named("PatchWorkspaceRequest", PatchWorkspaceRequestSchema);
export const WorkspaceView = named("WorkspaceView", WorkspaceViewSchema);
export const ListWorkspacesResponse = named("ListWorkspacesResponse", ListWorkspacesResponseSchema);
export const WorkspacePage = named("WorkspacePage", WorkspacePageSchema);
export const DeleteWorkspaceResponse = named("DeleteWorkspaceResponse", DeleteWorkspaceResponseSchema);
export const MeResponse = named("MeResponse", MeResponseSchema);
export const ResetTenantRequest = named("ResetTenantRequest", ResetTenantRequestSchema);
export const CredentialCoverageRequest = named("CredentialCoverageRequest", CredentialCoverageRequestSchema);
export const CredentialCoverage = named("CredentialCoverage", CredentialCoverageSchema);
export const ListWorkspaceEventsResponse = named("ListWorkspaceEventsResponse", ListWorkspaceEventsResponseSchema);
export const WorkspaceEventsExport = named("WorkspaceEventsExport", WorkspaceEventsExportSchema);
export const TurnEndsExport = named("TurnEndsExport", TurnEndsExportSchema);
export const TenantStatus = named("TenantStatus", TenantStatusSchema);
export const McpPreviewRequest = named("McpPreviewRequest", McpPreviewRequestSchema);
