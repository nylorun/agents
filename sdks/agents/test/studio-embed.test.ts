import { expect, it } from "vitest";
import { StudioEmbedMessageSchema, STUDIO_EMBED_MESSAGE_TYPE, studioRoute } from "../src/studio-embed.js";

it("names Studio's pages as routes an embedder navigates to", () => {
  expect(studioRoute("tn_1")).toBe("/tenants/tn_1");
  expect(studioRoute("tn_1", { session: "s/1" })).toBe("/tenants/tn_1/sessions/s%2F1");
  expect(studioRoute("tn_1", { agent: "triage" })).toBe("/tenants/tn_1/agents/triage");
  expect(studioRoute("tn_1", { workspace: "team/build" })).toBe("/tenants/tn_1/workspaces/team%2Fbuild");
  expect(studioRoute("tn_1", { page: "workspaces" })).toBe("/tenants/tn_1/workspaces");
  // Each is a route the message contract takes.
  for (const route of [studioRoute("tn_1", { session: "s/1" }), studioRoute("tn_1", { page: "agents" })])
    expect(
      StudioEmbedMessageSchema.safeParse({ type: STUDIO_EMBED_MESSAGE_TYPE, protocol: 1, kind: "navigate", route }).success,
    ).toBe(true);
});
