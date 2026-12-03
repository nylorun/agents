import { Agent } from "@nylorun/agents";

// To give the assistant tools, serve them from a remote MCP server of yours, which the Runtime
// calls (it runs no code of yours during a session):
//
//   .mcp({ orders: { type: "streamable-http", url: "https://orders.example.com/mcp" } })
//
// added below; the model then sees its tools as `orders__<tool>`.

export const assistant = Agent({ id: "assistant", name: "Assistant" })
  .instructions("You are a helpful assistant. Answer concisely and remember conversation context.")
  .build();
