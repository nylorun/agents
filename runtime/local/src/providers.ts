/** The model providers a person can use with their own key, and whether the key works. */
import { getModels } from "@earendil-works/pi-ai/compat";
import type { ModelProvider } from "@nylorun/core/runtime-api";
import { envNameOf } from "./model.js";
import type { Keys } from "./settings.js";

/** The name of each, and an address that refuses a wrong key. */
const PROVIDERS = {
  anthropic: ["Anthropic", "https://api.anthropic.com/v1/models"],
  openai: ["OpenAI", "https://api.openai.com/v1/models"],
  google: ["Google Gemini", "https://generativelanguage.googleapis.com/v1beta/models"],
  openrouter: ["OpenRouter", "https://openrouter.ai/api/v1/key"],
  xai: ["xAI", "https://api.x.ai/v1/models"],
  mistral: ["Mistral", "https://api.mistral.ai/v1/models"],
  deepseek: ["DeepSeek", "https://api.deepseek.com/models"],
  groq: ["Groq", "https://api.groq.com/openai/v1/models"],
  together: ["Together AI", "https://api.together.ai/v1/models"],
  fireworks: ["Fireworks", "https://api.fireworks.ai/inference/v1/models"],
  cerebras: ["Cerebras", "https://api.cerebras.ai/v1/models"],
} as const;
type Provider = keyof typeof PROVIDERS;

const CHECK_MS = 10_000;

/** Whether the provider refuses `key`. One that can't be asked refuses nothing. */
async function refuses(provider: Provider, key: string): Promise<boolean> {
  const headers: Record<string, string> = provider === "anthropic" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : provider === "google" ? { "x-goog-api-key": key } : { authorization: `Bearer ${key}` };
  const answer = await fetch(PROVIDERS[provider][1], { headers, signal: AbortSignal.timeout(CHECK_MS) }).catch(() => undefined);
  // Google says 400 for a key it doesn't know.
  return answer !== undefined && (answer.status === 401 || answer.status === 403 || (provider === "google" && answer.status === 400));
}

export function openProviders(keys: Keys, refused: typeof refuses = refuses) {
  /** What each key was found to be; a changed key is asked about again. */
  const checked = new Map<string, { key: string; refused: Promise<boolean> }>();
  return {
    list: (): Promise<ModelProvider[]> =>
      Promise.all(
        (Object.keys(PROVIDERS) as Provider[]).map(async (provider) => {
          const secret = envNameOf(provider);
          const key = keys[secret];
          if (key && checked.get(provider)?.key !== key) checked.set(provider, { key, refused: refused(provider, key) });
          const models = getModels(provider).map(({ id, name }) => ({ id: `${provider}/${id}`, name }));
          return { provider, name: PROVIDERS[provider][0], secret, key: !key ? "missing" : (await checked.get(provider)!.refused) ? "refused" : "ready", models };
        }),
      ),
  };
}
export type Providers = ReturnType<typeof openProviders>;
