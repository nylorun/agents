---
"@nylorun/runtime": patch
---

Sandboxes start again on Agent Substrate: the sandbox gateway's mTLS connection to atenet-router also offers X25519, which is all the router's listener accepts besides P-256. Since 0.63.0-beta the gateway offered only post-quantum groups and P-384, so every handshake failed with `sandbox.start_failed` ("tls: handshake failure"). The gateway still picks a post-quantum group whenever the router offers one; the Runtime's own servers keep the strict profile.
