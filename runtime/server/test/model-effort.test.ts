/**
 * Reasoning effort at the Model Gate (Host feature `model-effort`): the operator's default and
 * ceiling, and a level the model lacks sent as the highest it has below.
 */
import { afterEach, expect, it } from "vitest";
import { catalogModel, hostModelCatalog } from "../src/model/catalog.js";
import { effortFor, effortsOf } from "../src/shared/model/effort.js";
import { DEFAULT_HOST_TUNING, useHostTuning } from "../src/tuning.js";

const model = (provider: string, id: string) => {
  const found = catalogModel(provider, id);
  if (!found) throw new Error(`${provider}/${id} is not in the catalog`);
  return found;
};
const operator = { effortDefault: "medium", effortMax: "max" } as const;

afterEach(() => useHostTuning(DEFAULT_HOST_TUNING));

it("lists the levels a model takes, and none for a model that doesn't reason", () => {
  expect(effortsOf(model("anthropic", "claude-opus-4-7"))).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(effortsOf(model("anthropic", "claude-opus-4-6"))).toEqual(["low", "medium", "high", "max"]);
  expect(effortsOf(model("openai", "gpt-4.1"))).toEqual([]);
});

it("sends the call's level, else the operator's default, at most the ceiling", () => {
  const opus = model("anthropic", "claude-opus-4-7");
  expect(effortFor(opus, "high", operator)).toBe("high");
  expect(effortFor(opus, undefined, operator)).toBe("medium");
  expect(effortFor(opus, undefined, { ...operator, effortDefault: "low" })).toBe("low");
  expect(effortFor(opus, "max", { ...operator, effortMax: "high" })).toBe("high");
  expect(effortFor(model("openai", "gpt-4.1"), "high", operator)).toBeUndefined();
});

it("sends a level the model lacks as the highest it has below, else its lowest", () => {
  // pi-ai's own clamp would go up, to max.
  expect(effortFor(model("anthropic", "claude-opus-4-6"), "xhigh", operator)).toBe("high");
  expect(effortFor(model("anthropic", "claude-haiku-4-5"), "max", operator)).toBe("high");
});

it("lists each catalog model's levels, up to the operator's ceiling", () => {
  const levels = (tuning = DEFAULT_HOST_TUNING) => {
    useHostTuning(tuning);
    const anthropic = hostModelCatalog().providers.find((provider) => provider.id === "anthropic")!;
    return anthropic.models.find((entry) => entry.id === "claude-opus-4-7")!.efforts;
  };
  expect(levels()).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(levels({ ...DEFAULT_HOST_TUNING, gates: { ...DEFAULT_HOST_TUNING.gates, effortMax: "medium" } })).toEqual(["low", "medium"]);
});
