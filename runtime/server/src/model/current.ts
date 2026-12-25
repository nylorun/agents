/** The descriptor of the model a Tenant's turns use now. */
import { CUSTOM_MODEL_SETTING_DEFAULTS, type HostModelView, type SessionModelChoice } from "@nylorun/core/contracts";
import type { ModelDescriptor } from "@nylorun/core/harness-api";
import { FIXTURE_DESCRIPTOR, hostModelDescriptor } from "../shared/model/descriptor.js";
import type { SessionStore } from "../store/types.js";
import { readAddedInputs, usesFixtureModel } from "../tenant/model-setting.js";

/**
 * The model the Tenant's turns use now: the fixture model's descriptor when the Tenant uses it,
 * else a session's own model's (`choice`, while its provider is connected), else its active
 * model's; undefined when none is configured (a test's scripted provider, say).
 */
export async function currentModelDescriptor(
  ctx: {
    readonly store: SessionStore;
    readonly vault: { getHostModel(choice?: SessionModelChoice): Promise<HostModelView> };
  },
  choice?: SessionModelChoice,
): Promise<ModelDescriptor | undefined> {
  const { fixture, added } = await ctx.store.tx(async (t) => ({
    fixture: await usesFixtureModel(t),
    added: await readAddedInputs(t),
  }));
  if (fixture) return FIXTURE_DESCRIPTOR;
  const view = await ctx.vault.getHostModel(choice);
  return view.configured ? hostModelDescriptor(view, added) : undefined;
}

/**
 * The context window, in tokens, of the Tenant's model now; without one, or one the catalog does
 * not know, it is assumed small (`CUSTOM_MODEL_SETTING_DEFAULTS`), as for a custom endpoint.
 */
export async function currentContextWindow(
  ctx: Parameters<typeof currentModelDescriptor>[0],
): Promise<number> {
  return (await currentModelDescriptor(ctx))?.contextWindow ?? CUSTOM_MODEL_SETTING_DEFAULTS.contextWindow;
}
