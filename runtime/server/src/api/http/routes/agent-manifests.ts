/**
 * Agents (`/v1/agents/**`, mounted by `agent-definitions.ts`): publish, read, list and delete the
 * named, versioned definitions sessions run, each with a harness and a runtime section. A session
 * pins the version it opens on: a publish moves none. Reading needs `agents:read` (or
 * `agents:publish`), publishing and deleting `agents:publish`, from any client. A token caller
 * reaches none: a definition holds an agent's instructions, tools and servers. A publish may send
 * an agent folder by hash instead: the Runtime compiles it and keeps it as the version's source,
 * and `source/diff` compares two versions' sources.
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import {
  AGENT_FOLDER_MEDIA_TYPE,
  contentTypeFor,
  isAgentManifestName,
  PutAgentFolderRequestSchema,
  PutAgentManifestRequestSchema,
} from "@nylorun/core/contracts";
import {
  AgentManifestPlan,
  AgentManifestSource,
  AgentManifestSourceDiff,
  AgentManifestVersions,
  AgentManifestView,
  DeleteAgentManifestResponse,
  ListAgentManifestsResponse,
  PutAgentFolderRequest,
  PutAgentManifestRequest,
  SaveAgentManifestResponse,
} from "../../components.js";
import { requirePrincipal } from "../../../tenant/auth.js";
import { fail } from "../../../tenant/http.js";
import {
  agentManifestVersions,
  deleteAgentManifest,
  diffAgentManifestSources,
  getAgentManifest,
  getAgentManifestSource,
  listAgentManifests,
  readAgentManifestSourceFile,
  saveAgentFolder,
  saveAgentManifest,
} from "../../../tenant/agent-manifests.js";
import type { TenantEnv } from "../app.js";
import { readJson } from "../body.js";
import { tenantRoute, type RouteAccess } from "../define.js";
import { jsonResponse } from "../respond.js";

/** `agents:read` reads agents, `agents:publish` publishes and deletes them. */
const DEFINITION_READ: RouteAccess = { credentials: ["application", "subject"], scopes: ["agents:read", "agents:publish"] };
const DEFINITION_WRITE: RouteAccess = { credentials: ["application", "subject"], scopes: ["agents:publish"] };

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const namePath = z.object({
  name: z.string().meta({ description: "The agent manifest's name, such as `triage`" }),
});

function nameOf(value: string | undefined): string {
  if (!isAgentManifestName(value))
    return fail(400, "An agent manifest's name is 1-64 letters, digits, '.', '_' and '-', starting with a letter or digit");
  return value;
}

function versionOf(value: string | undefined): number {
  const version = Number(value);
  if (!Number.isInteger(version) || version < 1) return fail(400, "version is a positive integer");
  return version;
}

/** `If-Match: <version>` (or `"<version>"`), when sent. */
function ifMatchOf(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const version = Number(value.trim().replace(/^W\//, "").replace(/^"|"$/g, ""));
  if (!Number.isInteger(version) || version < 0) return fail(400, "If-Match is the version you read: a whole number, 0 for none yet");
  return version;
}

/** Where the routes are mounted. */
export interface ManifestRoutesAt {
  /** `/v1/agents`. */
  readonly base: string;
  readonly tag: string;
}

export function agentManifestRoutes(api: OpenAPIHono<TenantEnv>, at: ManifestRoutesAt): void {
  const READ = DEFINITION_READ;
  const WRITE = DEFINITION_WRITE;
  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: at.base,
      tags: [at.tag],
      summary: "List agent manifests",
      description: "Each agent's latest version, by name, with how many sessions run it (`agents`).",
      responses: { 200: json(ListAgentManifestsResponse, "The manifests") },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      return jsonResponse(200, await listAgentManifests(c.env.tenant));
    },
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "put",
      path: `${at.base}/{name}`,
      tags: [at.tag],
      summary: "Publish an agent",
      description:
        "Publishes the definition as the agent's next version, or answers the latest unchanged when nothing differs. A session pins the version it opened on and keeps it, so a publish moves no session; a new session takes the latest unless it names `name@n`. `runtime.lifecycle.deleteAfter` is ignored (`lifecycle_delete_after_ignored`): the Tenant's retention deletes a session that is not kept, with its sandbox, once it is unused. The Runtime checks the harness and runtime sections against each other: a custom harness needs a pod with an image, every credential the harness names is a declared slot of the right type, and the runtime's kind gives the loop the sandbox it needs; every gap is named in one `422 manifest_inconsistent` (`details.gaps`). `If-Match: <version>` refuses the save with `412 manifest_changed` when the latest version is no longer the one you read (`0` for a manifest that does not exist yet). With `?dryRun=true` the answer is the plan: the changes by section, every reason a save would be refused (`errors`, the gaps first), and warnings (`moves` and `behind` are always zero: a publish moves no session); nothing is saved. Clients compose the authoring files and drop their `$schema` before they send one document. The document is agent manifest v8, or agent manifest v9 (feature `agent-manifest-v9`: an agent as an Agent Plugin, `plugin`, with its Runtime Configuration, `runtime`), which the Runtime lowers to the agent manifest v8 it runs and keeps as saved: the version's `manifest` is the lowered body and its `document` the v9 document, whose hash the version records; one that does not lower is `400` naming each reason (`details.issues`). With `Content-Type: application/vnd.nylorun.folder+json` the body is an agent folder by hash instead (feature `agent-folders`): every file uploaded first with `PUT /v1/definition-files/sha256:<hex>`, the Runtime compiles it with `@nylorun/core/folder`, a folder that does not compile is `422 folder_invalid` (`details.diagnostics`, each with its file, line and column), and the version keeps the folder as its source; the plan adds the compiled `manifest`, the compiler's `diagnostics` and `compiler`. An agent plugin folder (`plugin.json` at its root, compiler `agent-plugin/1`) compiles to agent manifest v9, kept as a v9 document is; a v9 save's plan adds the lowered `manifest` and the `document`.",
      request: {
        params: namePath,
        query: z.object({
          dryRun: z.enum(["true", "false"]).optional().meta({ description: "`true`: answer the plan and save nothing" }),
        }),
        body: {
          required: true,
          content: {
            "application/json": { schema: PutAgentManifestRequest },
            [AGENT_FOLDER_MEDIA_TYPE]: { schema: PutAgentFolderRequest },
          },
        },
      },
      responses: {
        200: json(z.union([SaveAgentManifestResponse, AgentManifestPlan]), "The version saved, or the plan with dryRun"),
        400: {
          description:
            "The manifest breaks the Tenant's limits, has a tool that runs code, or names files the Runtime does not hold (`definition_files_missing`)",
        },
        412: { description: "If-Match named a version that is no longer the latest (`manifest_changed`)" },
        413: { description: "A skill's files hold more than the manifest's skill limit together (`limit_exceeded`)" },
        422: {
          description:
            "The harness and runtime sections do not fit (`manifest_inconsistent`, `details.gaps`), or an agent folder does not compile (`folder_invalid`, `details.diagnostics`)",
        },
      },
    },
    async (c) => {
      const name = nameOf(c.req.param("name"));
      const ifMatch = ifMatchOf(c.req.header("if-match"));
      const options = { ...(ifMatch === undefined ? {} : { ifMatch }), ...(c.req.query("dryRun") === "true" ? { dryRun: true } : {}) };
      const media = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (media === AGENT_FOLDER_MEDIA_TYPE) {
        const folder = PutAgentFolderRequestSchema.parse(await readJson(c));
        return jsonResponse(200, await saveAgentFolder(c.env.tenant, name, folder, c.get("scope"), options));
      }
      const body = PutAgentManifestRequestSchema.parse(await readJson(c));
      return jsonResponse(
        200,
        options.dryRun
          ? await saveAgentManifest(c.env.tenant, name, body, c.get("scope"), { ...options, dryRun: true })
          : await saveAgentManifest(c.env.tenant, name, body, c.get("scope"), { ...options, dryRun: false }),
      );
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: `${at.base}/{name}`,
      tags: [at.tag],
      summary: "Get an agent manifest",
      description: "Its latest version.",
      request: { params: namePath },
      responses: { 200: json(AgentManifestView, "The latest version") },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      return jsonResponse(200, await getAgentManifest(c.env.tenant, nameOf(c.req.param("name"))));
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: `${at.base}/{name}/versions`,
      tags: [at.tag],
      summary: "List an agent manifest's versions",
      description: "Every version, newest first, with who saved it and how many Agents were made from it.",
      request: { params: namePath },
      responses: { 200: json(AgentManifestVersions, "The versions") },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      return jsonResponse(200, await agentManifestVersions(c.env.tenant, nameOf(c.req.param("name"))));
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: `${at.base}/{name}/versions/{version}`,
      tags: [at.tag],
      summary: "Get one version of an agent manifest",
      request: { params: namePath.extend({ version: z.string().meta({ description: "The version number" }) }) },
      responses: { 200: json(AgentManifestView, "The version") },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      return jsonResponse(200, await getAgentManifest(c.env.tenant, nameOf(c.req.param("name")), versionOf(c.req.param("version"))));
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: `${at.base}/{name}/versions/{version}/source`,
      tags: [at.tag],
      summary: "Get the folder a version was compiled from",
      description:
        "The agent folder the version was saved from (feature `agent-folders`): its compiler, size and every file, sorted by path. A version saved as JSON has none (`404`).",
      request: { params: namePath.extend({ version: z.string().meta({ description: "The version number" }) }) },
      responses: { 200: json(AgentManifestSource, "The folder") },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      return jsonResponse(
        200,
        await getAgentManifestSource(c.env.tenant, nameOf(c.req.param("name")), versionOf(c.req.param("version"))),
      );
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: `${at.base}/{name}/versions/{version}/source/files/{path}`,
      tags: [at.tag],
      summary: "Download one file of a version's folder",
      description: "Streams the file at `path` (its path in the folder, with `/` percent-encoded as `%2F`) as it was saved.",
      request: {
        params: namePath.extend({
          version: z.string().meta({ description: "The version number" }),
          path: z.string().meta({ description: "The file's path in the folder, percent-encoded" }),
        }),
      },
      responses: {
        200: {
          description: "The file's bytes",
          content: { "application/octet-stream": { schema: z.string().meta({ format: "binary" }) } },
        },
      },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      const path = c.req.param("path")!;
      const file = await readAgentManifestSourceFile(
        c.env.tenant,
        nameOf(c.req.param("name")),
        versionOf(c.req.param("version")),
        path,
      );
      return new Response(file.body, {
        status: 200,
        headers: { "content-type": contentTypeFor(path), "content-length": String(file.size) },
      });
    },
  );

  tenantRoute(
    api,
    READ,
    {
      method: "get",
      path: `${at.base}/{name}/source/diff`,
      tags: [at.tag],
      summary: "Compare two versions' folders",
      description:
        "The files added, removed and changed from version `from`'s source to version `to`'s, by path, a file changed when its SHA-256 differs (feature `agent-folders`). Each list is sorted by path. A version saved as JSON has no source (`404`).",
      request: {
        params: namePath,
        query: z.object({
          from: z.string().meta({ description: "The version to compare from" }),
          to: z.string().meta({ description: "The version to compare to" }),
        }),
      },
      responses: {
        200: json(AgentManifestSourceDiff, "What changed"),
        400: { description: "`from` or `to` is not a version number" },
        404: { description: "No such version, or one was saved as JSON and has no source" },
      },
    },
    async (c) => {
      requirePrincipal(c.get("scope"));
      const name = nameOf(c.req.param("name"));
      const from = Number(c.req.query("from"));
      const to = Number(c.req.query("to"));
      if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1)
        fail(400, "from and to are the versions to compare: positive integers");
      return jsonResponse(200, await diffAgentManifestSources(c.env.tenant, name, from, to));
    },
  );

  tenantRoute(
    api,
    WRITE,
    {
      method: "delete",
      path: `${at.base}/{name}`,
      tags: [at.tag],
      summary: "Delete an agent",
      description:
        "Deletes every version. Refused while a session runs one of them (`409 agent_in_use`, with `fix`): delete those sessions first.",
      request: { params: namePath },
      responses: {
        200: json(DeleteAgentManifestResponse, "Deleted, or there was none"),
        409: {
          description: "A session runs one of its versions (`agent_in_use`)",
        },
      },
    },
    async (c) => jsonResponse(200, await deleteAgentManifest(c.env.tenant, nameOf(c.req.param("name")))),
  );
}
