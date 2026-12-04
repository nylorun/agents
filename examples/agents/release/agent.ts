import { Agent } from "@nylorun/agents";
import { ordersServer } from "../shared/orders.js";

/**
 * `lookup_order` is a tool of the remote MCP server `orders`: the Runtime calls the examples'
 * tools service (`src/tools/server.ts`, which root `npm run dev` starts) and runs no code of
 * this project.
 */
export const assistant = Agent({ id: "assistant", name: "Order assistant" })
  .instructions("Help with orders. Always use lookup_order for order questions. Remember conversation context.")
  .mcp({ orders: ordersServer() })
  .build();
