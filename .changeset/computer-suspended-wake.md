---
"@nylorun/runtime": patch
---

A computer the Runtime suspended is woken by the Runtime again for the next command, also when the harness still holds an unexpired access to it: `computer.current` answers a URL no access holds while the computer isn't wanted running, so the harness opens it again. Before, Agent Substrate woke it on the held access's first request, and the computer ran with no idle timer, no `sandbox.starting` event and no metering until a later turn opened it.
