/**
 * Call the agent's tools from code that runs in its computer.
 *
 *   const { tools } = require("nylo");
 *   const issues = await tools.call("linear__list_issues", { team: "ENG" });
 *   const same = await tools.linear.list_issues({ team: "ENG" }); // server, then the tool's name on it
 *
 * Each call goes through the agent's harness like a call the model makes: the same tool policy,
 * credentials and limits, and it shows in the session's events. A failed call rejects with a
 * ToolError (`code`). Text that holds JSON comes back parsed. Calls run at once: use Promise.all.
 * Works only in a command the agent started with calling tools from code on.
 */
"use strict";
const http = require("node:http");

class ToolError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = "ToolError";
    this.code = code;
  }
}

function post(body) {
  const url = process.env.NYLO_TOOLS_URL;
  const token = process.env.NYLO_TOOLS_TOKEN;
  if (!url || !token)
    return Promise.reject(
      new ToolError(
        "tools.unavailable",
        "This command can't call tools (no NYLO_TOOLS_URL): calling tools from code is off for this agent, or its computer is older. Call the tool directly.",
      ),
    );
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    // The bridge is on loopback: a plain request, never through a proxy.
    const request = http.request(
      `${url}/call`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(data) },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          let answer;
          try {
            answer = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch {
            return reject(new ToolError("tools.failed", `The bridge answered ${response.statusCode}`));
          }
          if (answer.error) return reject(new ToolError(answer.error.code ?? "tool.failed", answer.error.message ?? ""));
          resolve(parsed(answer.output));
        });
      },
    );
    request.on("error", reject);
    request.end(data);
  });
}

function parsed(output) {
  if (typeof output === "string" && /^\s*[[{]/.test(output)) {
    try {
      return JSON.parse(output);
    } catch {
      return output;
    }
  }
  return output;
}

/** Calls the tool `name` (as the model knows it, e.g. "linear__list_issues") with `input`. */
function call(name, input = {}) {
  return post({ name, input });
}

const tools = new Proxy(
  { call, ToolError },
  {
    get(target, server) {
      if (typeof server !== "string" || server in target || server === "then") return target[server];
      return new Proxy({}, { get: (_, tool) => (typeof tool === "string" && tool !== "then" ? (input = {}) => post({ server, tool, input }) : undefined) });
    },
  },
);

module.exports = { tools, call, ToolError };
