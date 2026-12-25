/**
 * Model calls, with the person's own keys: the Runtime's one model adapter, given the model and the
 * key a call needs. A key is read here and goes nowhere but its provider.
 */
import { findEnvKeys, getEnvApiKey } from "@earendil-works/pi-ai/compat";
import type { ModelDescriptor } from "@nylorun/core/harness-api";
import type { AgentManifest } from "@nylorun/core/contracts";
import { mediaReferenceOf } from "@nylorun/core/define";
import { FileUnavailableError } from "../../server/src/shared/files.js";
import { hostModelDescriptor } from "../../server/src/shared/model/descriptor.js";
import { piModel } from "../../server/src/shared/model/pi-model.js";
import type { HostModelSecret } from "../../server/src/shared/credentials/types.js";
import { treeOf } from "./agent.js";
import type { Files } from "./files.js";
import { LocalError, type Keys } from "./settings.js";

/** The provider name of an OpenAI-compatible server at `NYLORUN_MODEL_URL`, such as a model on this computer. */
const CUSTOM = "custom";

/** The model `name` (`<provider>/<model>`) with its key, or why it can't be used. */
export function modelOf(name: string, keys: Keys): HostModelSecret {
  const slash = name.indexOf("/");
  const [provider, model] = [name.slice(0, slash), name.slice(slash + 1)];
  if (slash < 1 || !model) throw new LocalError(400, `The model ${JSON.stringify(name)} is not <provider>/<model>, such as anthropic/claude-sonnet-5-5`);
  if (provider === CUSTOM) {
    const baseUrl = keys.NYLORUN_MODEL_URL;
    if (!baseUrl) throw new LocalError(400, `The model ${name} needs NYLORUN_MODEL_URL, the address of its OpenAI-compatible server`);
    const inputs = keys.NYLORUN_MODEL_INPUTS?.split(",").map((input) => input.trim());
    return {
      provider,
      model,
      baseUrl,
      ...(inputs ? { settings: { inputs } as HostModelSecret["settings"] } : {}),
      authType: "api_key",
      credential: { type: "api_key", key: keys.NYLORUN_MODEL_KEY ?? "none" },
    };
  }
  if (!hostModelDescriptor({ provider, model })) throw new LocalError(400, `No model ${JSON.stringify(name)} is known`);
  const key = getEnvApiKey(provider, keys as Record<string, string>);
  if (!key) throw new LocalError(400, `No key for ${provider}: set ${envNameOf(provider)} in .env`);
  return { provider, model, authType: "api_key", credential: { type: "api_key", key } };
}

/** The variable a provider's key is read from, for the message that asks for it. */
function envNameOf(provider: string): string {
  if (provider === CUSTOM) return "NYLORUN_MODEL_KEY";
  // Asked with every name set, the registry answers with the ones it reads.
  const every = new Proxy({} as Record<string, string>, { get: () => "set" });
  return findEnvKeys(provider, every)?.at(-1) ?? `the key of ${provider}`;
}

export const descriptorOf = (secret: HostModelSecret): ModelDescriptor => hostModelDescriptor(secret)!;

/** The models the subagents that name their own run on, by path; one without a key runs on the agent's. */
export function subagentModels(manifest: AgentManifest, keys: Keys): Record<string, ModelDescriptor> {
  const models: Record<string, ModelDescriptor> = {};
  for (const { path, manifest: child } of treeOf(manifest).slice(1)) {
    if (typeof child.model !== "string") continue;
    try {
      models[path] = descriptorOf(modelOf(child.model, keys));
    } catch (error) {
      if (!(error instanceof LocalError)) throw error;
    }
  }
  return models;
}

/** Calls the model `name` with the harness's request. */
export function modelCaller(files: Files, keys: Keys) {
  return (name: string, call: Parameters<ReturnType<typeof piModel>>[0], context: Parameters<ReturnType<typeof piModel>>[1]) =>
    piModel({
      readHostModel: () => modelOf(name, keys),
      keyHint: `Check ${envNameOf(name.slice(0, name.indexOf("/")))}.`,
      files: async (reference) => {
        const file = mediaReferenceOf(reference);
        if (!file) throw new FileUnavailableError("Expected a file reference.");
        const { artifact, bytes } = await files.open(file.artifactId, file.version);
        return { name: artifact.name, mediaType: artifact.contentType, bytes };
      },
    })(call, context);
}
