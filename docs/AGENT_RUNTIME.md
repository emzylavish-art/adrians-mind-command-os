# Agent runtime

## Definitions

Ten templates live in `AGENT_TEMPLATES`. Adding one copies it onto the device. Archive hides it. Editing the tool list is how a test forces a single step such as `gmail_send` or `model`. Agent definitions also pin a model-call ceiling of zero to eight calls per run (legacy default eight); zero blocks model steps without changing the tool allowlist.

Each run has a state: queued, running, waiting_approval, waiting_external, paused, completed, failed, or canceled.

## Step rules

- `list_projects`, `list_chats`, and `search_notes` use the existing local lookup.
- `web_search` uses only a search function the caller supplies. The Runs button does not supply one, so the run waits and stores no citations.
- `browser` is a protected publish action. Without approval, nothing opens. Without a driver, the event says no page was opened.
- `gmail_read` and `gmail_send` never touch Google. A send asks first, then reports that no mailbox is connected.
- The browser-local Runs worker does not call a provider for `model`. The durable model path requires the exact one-use approval and a persisted one-call claim. The per-agent `maxModelCalls` cap (0–8) is pinned to each run and combines with any stricter persistent-run limit. A claim reserves a slot, a proven pre-dispatch refusal releases it, and a confirmed or unresolved dispatched operation stays counted; unknown outcomes are not retried. The durable call goes through the shared provider-dispatch reservation and settlement path, with optional monetary reservations handled separately. The server rechecks the exact approval and persistent free-only/check-in/duration gates at the transport boundary. Owners can reconcile the exact uncertain operation after checking provider activity: confirmed not-sent pauses for fresh approval without consuming a slot; confirmed sent with no reply consumes a slot and closes the run. This does not clear a financial hold. The cap is a provider-call ceiling, not a token, price, or across-run budget.
- `delegate` creates one or two child runs according to the parent's pinned `maxDelegatedChildren` setting (hard maximum two), and only when the tool is allowlisted. If a goal has more independent parts than the cap, excess parts are grouped into the last child; nothing is silently dropped. Children remain one level deep and cannot delegate again.

Emergency stop cancels non-terminal runs. A lease held by another worker is not stolen. Four runs are processed per tick.

## What this is not

It is not a durable queue, a hosted process, or a multi-agent swarm with a model in the loop. Run worker once is the local execution path.
