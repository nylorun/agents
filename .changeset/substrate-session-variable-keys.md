---
"@nylorun/runtime": minor
---

On Agent Substrate, a session's shell variables reach their hosts: a sandbox's keyed hosts now include the exact hosts of the variables its workspace's sessions see (with a credential provider for sessions), and the decide route releases each from the session's vaults. A host only a variable the workspace can't use lists is keyed too, unless the network allows it; its requests are refused and the session gets `credential.missing` naming the variable, as egress-gate does for its stand-in. Before, only workspace secrets and a person's keys were keyed there, so a session variable's host was unreachable.
