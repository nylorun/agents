"""Call the agent's tools from code that runs in its computer.

    from nylo import tools

    issues = tools.call("linear__list_issues", {"team": "ENG"})
    issues = tools.linear.list_issues(team="ENG")   # server, then the tool's name on it

Each call goes through the agent's harness like a call the model makes: the same tool policy,
credentials and limits, and it shows in the session's events. A failed call raises ToolError.
Text that holds JSON comes back parsed. Calls block; run several at once with threads
(concurrent.futures). Works only in a command the agent started with calling tools from code on.
"""

import http.client
import json
import os
import urllib.parse

__all__ = ["tools", "ToolError", "call"]


class ToolError(Exception):
    """A tool call that failed: `code` says why (tool.denied, tool.needs_approval, mcp.tool, ...)."""

    def __init__(self, code, message):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _post(body):
    url = os.environ.get("NYLO_TOOLS_URL")
    token = os.environ.get("NYLO_TOOLS_TOKEN")
    if not url or not token:
        raise ToolError(
            "tools.unavailable",
            "This command can't call tools (no NYLO_TOOLS_URL): calling tools from code is off for "
            "this agent, or its computer is older. Call the tool directly.",
        )
    parsed = urllib.parse.urlsplit(url)
    # The bridge is on loopback: a plain connection, never through a proxy.
    connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=None)
    try:
        connection.request(
            "POST",
            "/call",
            body=json.dumps(body),
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        )
        response = connection.getresponse()
        answer = json.loads(response.read() or b"{}")
    finally:
        connection.close()
    error = answer.get("error")
    if error:
        raise ToolError(error.get("code", "tool.failed"), error.get("message", ""))
    return _parsed(answer.get("output"))


def _parsed(output):
    if isinstance(output, str) and output.strip()[:1] in ("{", "["):
        try:
            return json.loads(output)
        except ValueError:
            return output
    return output


def call(name, input=None, **kwargs):
    """Calls the tool `name` (as the model knows it, e.g. "linear__list_issues") with `input`."""
    return _post({"name": name, "input": {**(input or {}), **kwargs}})


class _Server:
    def __init__(self, server):
        self._server = server

    def __getattr__(self, tool):
        if tool.startswith("__"):
            raise AttributeError(tool)

        def invoke(input=None, **kwargs):
            return _post({"server": self._server, "tool": tool, "input": {**(input or {}), **kwargs}})

        return invoke


class _Tools:
    """`tools.call(name, input)`, or `tools.<server>.<tool>(**input)`."""

    call = staticmethod(call)
    ToolError = ToolError

    def __getattr__(self, server):
        if server.startswith("__"):
            raise AttributeError(server)
        return _Server(server)


tools = _Tools()
