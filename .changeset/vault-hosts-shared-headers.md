---
"@nylorun/runtime": patch
---

On Agent Substrate, a host that several vault variables name now replaces each variable's own header, and the decide route names the variable whose header the request carried. Before, two variables on one host with different headers (one in `Authorization`, one in a custom header) keyed the host with the first one's headers only, so the other's stand-in left the sandbox unchecked, and a refusal named the host's first variable.
