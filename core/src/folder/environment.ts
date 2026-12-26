/**
 * `environment.json`: the computer an agent needs, declared once in its folder. Wherever the
 * agent runs, the Runtime there builds this computer, or stops and names what it can't meet.
 *
 * ```json
 * {
 *   "image": "ghcr.io/nylorun/computer-browser:1",
 *   "network": { "access": "limited", "allowedHosts": ["staging.example.com"] },
 *   "setup": "mkdir -p reports",
 *   "env": { "REPORT_MODE": "daily" },
 *   "credentials": [{ "name": "STAGING_KEY", "hosts": ["staging.example.com"] }],
 *   "resources": { "cpus": 2, "memory": "4GiB", "disk": "10GiB" }
 * }
 * ```
 *
 * It holds what changes what the agent can do. How it is run (when an idle computer stops, how
 * much an organization allows) is the Runtime's, and what the harness does is `AGENT.md`'s.
 */
import { z } from "zod";
import { ANY_HOST, EnvironmentSecretSlotSchema, RuntimeSectionSchema, environmentSecretNameError, type RuntimeSection } from "../contracts.js";

/** The file that declares an agent's computer. */
export const ENVIRONMENT_FILE = "environment.json";
export const NETWORK_ACCESS = ["off", "limited", "open"] as const;

const fields = RuntimeSectionSchema.shape;
const resources = fields.resources.unwrap().shape;
const secret = EnvironmentSecretSlotSchema.options[0].shape;

export const MAX_REPOSITORIES = 10;

/** `https://host/owner/name(.git)`: a host name, a path of safe segments, nothing else. */
const REPOSITORY_URL_PATTERN = /^https:\/\/[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+(\/[A-Za-z0-9._~-]+){1,8}\/?$/;
const REPOSITORY_REF_PATTERN = /^[A-Za-z0-9._/+-]{1,200}$/;
const REPOSITORY_PATH_SEGMENT = /^[A-Za-z0-9._-]{1,100}$/;

function isSafeRef(ref: string): boolean {
  if (/^[0-9a-f]{40}$/.test(ref)) return true;
  return REPOSITORY_REF_PATTERN.test(ref) && !ref.startsWith("-") && !ref.includes("..") && !ref.includes("//") && !ref.includes("@{") && !ref.endsWith(".") && !ref.endsWith("/");
}

function isSafeWorkspacePath(path: string): boolean {
  const clean = path.replace(/\/+$/, "");
  const segments = clean.split("/").slice(1);
  return clean.startsWith("/workspace/") && segments.length >= 2 && segments.length <= 10 && segments.every((segment) => REPOSITORY_PATH_SEGMENT.test(segment) && segment !== "." && segment !== "..");
}

export const GitRepositorySchema = z.strictObject({
  type: z.literal("git_repository"),
  url: z
    .string()
    .regex(REPOSITORY_URL_PATTERN, "must be an https URL of a repository, such as https://github.com/acme/app, with no user, port, query or fragment")
    .meta({ description: "An https URL of a repository, with no user, port, query or fragment" }),
  ref: z
    .string()
    .refine(isSafeRef, "must be a branch, a tag or a 40-character commit")
    .nullable()
    .optional()
    .meta({ description: "A branch, tag or 40-character commit; default branch when left out" }),
  path: z
    .string()
    .refine(isSafeWorkspacePath, "must be a folder under /workspace, such as /workspace/app")
    .optional()
    .meta({ description: "Absolute destination under /workspace" }),
});
export type GitRepository = z.infer<typeof GitRepositorySchema>;

export const AgentEnvironmentSchema = z.strictObject({
  $schema: z.string().optional(),
  image: fields.image.meta({ description: "The Linux image the computer starts from, such as ghcr.io/nylorun/computer-browser:1; the Runtime's small default when left out" }),
  network: z
    .strictObject({
      access: z.enum(NETWORK_ACCESS).meta({ description: "off (no site), limited (only allowedHosts) or open (every public site)" }),
      allowedHosts: fields.network.unwrap().shape.allowedHosts.meta({ description: "With limited: the hosts it may reach, such as api.github.com or *.example.com" }),
    })
    .superRefine((network, ctx) => {
      if (network.access !== "limited" && network.allowedHosts !== undefined)
        ctx.addIssue({ code: "custom", path: ["allowedHosts"], message: `allowedHosts goes with "access": "limited", and access is ${JSON.stringify(network.access)}` });
      if (network.access === "limited" && !network.allowedHosts?.length)
        ctx.addIssue({ code: "custom", path: ["access"], message: 'limited names the hosts it may reach in allowedHosts; use "off" for none' });
      if (network.allowedHosts?.includes(ANY_HOST))
        ctx.addIssue({ code: "custom", path: ["allowedHosts"], message: 'every host is "access": "open"' });
    })
    .optional()
    .meta({ description: "What the computer may reach; no site when left out" }),
  setup: z.string().min(1).optional().meta({ description: "A shell script run once on a new computer, in /workspace, before the agent's first command" }),
  repositories: z
    .array(GitRepositorySchema)
    .max(MAX_REPOSITORIES)
    .superRefine((repositories, ctx) => {
      const seen = new Set<string>();
      for (const [index, repo] of repositories.entries()) {
        const clean = (repo.path ?? `/workspace/${repo.url.replace(/\/+$/, "").split("/").at(-1)?.replace(/\.git$/, "") ?? "repository"}`).replace(/\/+$/, "");
        if (seen.has(clean)) ctx.addIssue({ code: "custom", path: [index, "path"], message: `${clean} is already used by another repository` });
        seen.add(clean);
      }
    })
    .optional()
    .meta({ description: "Git repositories cloned into /workspace once when a session's computer starts" }),
  env: fields.env.meta({ description: "Plain variables every command gets; never a secret" }),
  credentials: z
    .array(
      z.strictObject({
        name: z.string().superRefine((name, ctx) => {
          const message = environmentSecretNameError("environment_secret", name);
          if (message) ctx.addIssue({ code: "custom", message });
        }),
        hosts: secret.allowedHosts,
        description: z.string().optional(),
      }),
    )
    .superRefine((credentials, ctx) => {
      const seen = new Set<string>();
      for (const [index, { name }] of credentials.entries()) {
        if (seen.has(name)) ctx.addIssue({ code: "custom", path: [index, "name"], message: `credentials names ${name} twice` });
        seen.add(name);
      }
    })
    .optional()
    .meta({ description: "The keys its commands use, by variable name, and the hosts each is sent to; never a value. Commands see a placeholder" }),
  resources: z
    .strictObject({ cpus: resources.cpus, memory: resources.memory, disk: fields.storage })
    .optional()
    .meta({ description: "The computer's size: cpus, memory and disk, such as 4GiB" }),
});
export type AgentEnvironment = z.infer<typeof AgentEnvironmentSchema>;

/** The runtime section of the agent manifest that `environment` stands for. */
export function runtimeOfEnvironment(environment: AgentEnvironment): RuntimeSection {
  const { image, network, setup, env, credentials } = environment;
  const { disk, ...size } = environment.resources ?? {};
  return {
    kind: "pod",
    ...(image === undefined ? {} : { image }),
    ...(Object.keys(size).length === 0 ? {} : { resources: size }),
    ...(disk === undefined ? {} : { storage: disk }),
    ...(network === undefined ? {} : { network: { allowedHosts: network.access === "open" ? [ANY_HOST] : (network.allowedHosts ?? []) } }),
    ...(setup === undefined ? {} : { setup: [{ command: setup }] }),
    ...(env === undefined ? {} : { env }),
    ...(credentials === undefined || credentials.length === 0
      ? {}
      : {
          secrets: Object.fromEntries(
            credentials.map(({ name, hosts, description }) => [
              name,
              { type: "environment_secret" as const, allowedHosts: hosts, ...(description === undefined ? {} : { description }) },
            ]),
          ),
        }),
  };
}

/**
 * The `environment.json` that stands for `runtime`, a runtime section with a computer, or what
 * it can't say, by field: the rest of a runtime section is the Runtime's own to set.
 */
export function environmentOfRuntime(runtime: Readonly<Record<string, unknown>>): { environment: AgentEnvironment } | { left: string[] } {
  const { kind: _kind, $schema: _schema, image, resources: size, storage, network, setup, env, secrets, ...rest } = runtime as Record<string, any>;
  const left = Object.keys(rest);
  const commands: Record<string, unknown>[] = Array.isArray(setup) ? setup : [];
  if (commands.length > 1 || commands.some((item) => Object.keys(item).some((key) => key !== "command"))) left.push("setup");
  const slots = Object.entries((secrets ?? {}) as Record<string, Record<string, unknown>>);
  for (const [name, slot] of slots) if (slot.type !== "environment_secret" || slot.inject !== undefined || slot.required === true) left.push(`secrets.${name}`);
  if (left.length > 0) return { left };
  const hosts: string[] | undefined = network?.allowedHosts;
  const disk = { ...(size ?? {}), ...(storage === undefined ? {} : { disk: storage }) };
  return {
    environment: {
      ...(image === undefined ? {} : { image }),
      ...(hosts === undefined ? {} : { network: hosts.includes(ANY_HOST) ? { access: "open" } : hosts.length === 0 ? { access: "off" } : { access: "limited", allowedHosts: hosts } }),
      ...(commands.length === 0 ? {} : { setup: commands[0]!.command as string }),
      ...(env === undefined ? {} : { env }),
      ...(slots.length === 0
        ? {}
        : { credentials: slots.map(([name, slot]) => ({ name, hosts: slot.allowedHosts as string[], ...(slot.description === undefined ? {} : { description: slot.description as string }) })) }),
      ...(Object.keys(disk).length === 0 ? {} : { resources: disk }),
    },
  };
}
