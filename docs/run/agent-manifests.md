# Agent manifests are agents

The definitions you publish are agents: one named, versioned document per agent.

An agent manifest is what an agent is: its `harness` and `runtime` sections, published as the
agent's next version with `nylorun apply`, `client.agents.publish` or `PUT /v1/agents/{name}`.
What this page covered (publishing, plans, `If-Match`, versions, sources and diffs, what a
publish refuses) is on [Agents](agents.md). The format, file by file and field by field, is on
[Agent manifests](../build/agent-manifests.md).

`/v1/agent-manifests`, `client.agentManifests` and the `nylorun agent-manifests` commands are
gone; see [Migration notes](../upgrading/migration.md#agents-sessions-and-workspaces-protocol-19).
