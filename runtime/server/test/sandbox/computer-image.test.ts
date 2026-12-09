/** The image map: what a recipe's `image` runs, read at each computer start. */
import { describe, expect, it } from "vitest";
import { computerImageOf, DEFAULT_SANDBOX_IMAGE } from "../../src/sandbox/policy.js";

const ours = `ghcr.io/nylorun/computer-default:1@sha256:${"e".repeat(64)}`;

describe("computerImageOf", () => {
  it("runs the map's default for no image, else the built-in default", () => {
    expect(computerImageOf(undefined, { default: ours })).toBe(ours);
    expect(computerImageOf(undefined, undefined)).toBe(DEFAULT_SANDBOX_IMAGE);
    expect(computerImageOf("default", undefined)).toBe(DEFAULT_SANDBOX_IMAGE);
  });

  it("looks a name up in the map, and runs any other reference as it is", () => {
    expect(computerImageOf("default", { default: ours })).toBe(ours);
    expect(computerImageOf("node:24", { default: ours })).toBe("node:24");
  });
});
