# Chat improvement queue

- **Implemented and unit-tested:** tool timeline heading reflects running, awaiting confirmation, queued, failure/timeout, cancellation or completion rather than always claiming execution. `b1c4994`.
- **Next:** browser-test real authorized tool events and receipt links, including approval, cancellation and failure; verify source/owner scoping and preservation of draft and response on interruption. Account 3 owns execution and routing.
- **Not verified:** live tool calls, provider fallback, and voice playback from a real response in this iteration.
- **Receipt attribution safeguard:** the current timeline attaches audit IDs by tool name, not by individual call. When a tool appears more than once, Chat now withholds its receipt links and explains why; unique-tool receipts remain available. Eight targeted label/timeline tests, typecheck and changed-file ESLint passed. Real tool-call browser verification is still pending. Account 3 integration dependency: provide a stable call-level correlation between tool events and audit receipts so each repeated call can safely expose its own receipt.
