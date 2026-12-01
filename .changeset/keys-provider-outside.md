---
"@nylorun/runtime": patch
---

The Helm chart's keys provider can now fetch a person's keys from the outside credential source. `keysProvider.outside.url` names the source, and `keysProvider.outside.tokenSecret` names the Secret in the release's namespace that holds its token. Before this, the chart named no outside source, so on Agent Substrate every person's key was refused at the egress ("the Tenant names no outside credential source"). The keys provider's pod also takes `hostAliases`, so it reaches the source the way the gateway does.
