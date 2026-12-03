import { createServer } from "node:http";
import { toNodeListener } from "@nylorun/agents/ag-ui";
import { publishBriefCode } from "../../agents/repo-brief/publish.js";
import { lookupOrderCode } from "../../agents/shared/orders.js";
import { catalog } from "../../agents/shared/tools/index.js";
import { tools as clock } from "../../agents/shared/tools/catalog/now.js";
import { TOOLS_PORT, toolsService } from "../../agents/shared/tools/service.js";

// The examples' tools service: the code behind the agents' tools, served as remote MCP servers
// (`/<group>/mcp`): orders (lookup_order), briefs (publish_brief), clock (now) and the tools
// catalog. It listens on every interface: a local Tenant's Runtime runs in Docker and reaches
// this machine's `localhost` through the Docker host.
const groups = { orders: [lookupOrderCode], briefs: [publishBriefCode], clock, catalog: await catalog() };
const server = createServer(toNodeListener({ fetch: toolsService(groups) }));
server.listen(TOOLS_PORT, () =>
  console.log(
    `Tools service on http://localhost:${TOOLS_PORT}: ${Object.entries(groups)
      .map(([group, tools]) => `/${group}/mcp (${tools.map((tool) => tool.name).join(", ")})`)
      .join(", ")}`,
  ),
);
