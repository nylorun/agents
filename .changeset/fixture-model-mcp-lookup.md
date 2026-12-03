---
"@nylorun/runtime": patch
---

The fixture model's release demo also calls an MCP server's `lookup_order`: with no scripted marker, it looks up order `demo-123` with the offered tool named `lookup_order` or `<server>__lookup_order`, so an agent whose order lookup is a tool of a remote MCP server runs the same demo turn.
