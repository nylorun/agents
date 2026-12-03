import { tool } from "@nylorun/agents/define";
import { z } from "zod";
import { toolsServer } from "./tools/service.js";

/**
 * The order lookup's code, which the tools service serves as the MCP server `orders`
 * (`<TOOLS_URL>/orders/mcp`). Whether a call waits for a person is the Tenant's tool policy.
 */
export const lookupOrderCode = tool({
  name: "lookup_order",
  description: "Look up a sample order by ID. Try demo-123.",
  input: z.object({ orderId: z.string() }),
  output: z.object({ orderId: z.string(), status: z.string() }),
  async run({ orderId }) {
    return { orderId, status: orderId === "demo-123" ? "shipped" : "not found" };
  },
});

/** The MCP server an agent declares for `lookup_order`, at `url` (default TOOLS_URL, the tools service). */
export function ordersServer(options: { url?: string } = {}) {
  return toolsServer("orders", options.url);
}
