---
"@nylorun/runtime": patch
---

On Agent Substrate, every host of a vault variable is keyed, whatever the sandbox's network allows: a request that sends a key header to the host of a variable the session can't use is refused and the session gets `credential.missing`, instead of the variable's stand-in going out. A request without a key header passes untouched. A running sandbox's keyed hosts are checked at each turn start, and a change since its last apply (a vault given to the session, a credential added or its hosts edited) reaches its egress policy in place, without a restart: the sandboxes service takes `keysOnly` applies, and the Session Store records the keyed hosts applied (migration `0068_sandbox_keys_hash`).
