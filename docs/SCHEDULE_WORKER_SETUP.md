# Hosted schedule tick

## Current implementation

The shared-storage schedule pass is exposed at:

- `GET /api/mind/schedules/tick` for the Vercel Schedules path trigger.
- `POST /api/mind/schedules/tick` for an explicitly authorized manual worker.

The checked-in `vercel.json` defines exactly one static Vercel Schedules trigger:

- Name: `mind-os-hourly-worker` (existing schedule identifier)
- Cadence: `0 * * * *` (once every hour)
- Timezone: `UTC`
- Target: `/api/mind/schedules/tick`
- Method: `GET`

Do not add a parallel legacy `crons` entry for the same route. That would cause duplicate worker invocations.

Vercel Schedules path requests send `Authorization: Bearer <CRON_SECRET>`. The GET route validates this secret using constant-time comparison and requires at least 32 characters. The manual POST route keeps its separate `MIND_SCHEDULE_WORKER_TOKEN`; a cron secret alone cannot authorize manual POST calls.

## Plan and usage

Vercel Schedules is in public beta on all plans. The current connected Vercel team is on Hobby; Hobby includes 500 schedule creations and 5,000 runs per month. An hourly trigger is approximately 720 runs in a 30-day month (14.4% of the 5,000-run Hobby allowance), before any other schedules on the team. Vercel applies a 1–15 minute jitter window, so a reminder may wait until the next hourly pass plus scheduler jitter; exact-minute delivery is not promised. Pro and Enterprise usage is billed at $5 per million runs and $10 per million schedule creations. Verify the actual project and plan before activation.

The existing Vercel project `adrians-mind` has now been located in the connected account and is associated with this GitHub repository. Its latest observed Production deployment is from `main` at commit `59a440e`; the current PR branch has not been deployed. A Production/Preview `CRON_SECRET` environment-variable entry exists, but its value was deliberately not decrypted or inspected, so its length and validity are unverified. The project was not created, no deployment was performed, and schedule activation has not been claimed. Before relying on the worker, the owner must authorize release of the reviewed commit, confirm that `CRON_SECRET` contains at least 32 characters, and verify the `mind-os-hourly-worker` entry with the hourly cadence and successful executions in the Vercel Schedules dashboard.

## Execution boundary

This hourly trigger only calls `runLocalSchedulePass` with the hosted-worker policy. That pass uses the shared transactional database, owner-scoped schedule claims, lease checks, shared emergency-stop state, and the existing bounded local schedule execution path.

It does **not**:

- scan conversations for commitments or create proactive schedule suggestions;
- call a model or spend provider credits;
- invoke arbitrary MCP or HTTP tools;
- perform unapproved external writes;
- start or provision Paperclip;
- create a persistent always-on Node.js worker.

The opt-in conversation index, deterministic opportunity detector, approval-first suggestion queue, and reminder workflow are implemented in the existing workspace and schedule engine. Newly saved or edited user messages trigger an incremental refresh of only the changed conversation; the hourly worker performs a full reconciliation for deletions, scope changes, missed updates and cross-conversation consistency. The approval panel lets the owner edit the title, description, local date/time and time zone, then choose one-time, hourly/custom interval, daily, weekly, selected weekdays, monthly, or yearly recurrence. Calendar-based recurrence preserves the selected local wall-clock time across daylight-saving changes; month-end and leap-day dates clamp to the last valid day. Reminders remain approval-only and do not create agent runs or authorize tools. Model-assisted semantic scanning and richer cross-conversation inference are not part of this local deterministic pass. The hourly worker is the trigger for both opted-in review and due schedule execution.

## Activation and verification

1. Link this repository to the owner's existing Adrian's Mind OS Vercel project. Do not create a replacement project.
2. Add `CRON_SECRET` in that project's Production environment. Use a random secret of at least 32 characters. Never put it in Git.
3. Deploy the reviewed commit only after the owner authorizes the production release. This change does not authorize deployment.
4. Confirm the `mind-os-hourly-worker` schedule appears in the Vercel Schedules dashboard.
5. Confirm a scheduled GET reaches the protected route and returns a successful worker summary.
6. Inspect durable schedule/run records. A 200 response alone does not prove that a schedule was due or completed.
7. Check failed, skipped, recovered-lease, emergency-stop, and duplicate-invocation behavior.

Schedule delivery is a trigger, not a durable execution guarantee. The schedule worker's durable records and leases remain the source of truth. Because the hosted trigger runs once an hour and Vercel applies 1–15 minutes of jitter, a reminder can remain due until the next worker pass; the selected due time is not an exact-minute delivery guarantee.

## Conversation-based schedule discovery

Conversation discovery is opt-in and account-scoped. In Schedule Centre, choose a scan scope before any conversation indexing begins:
- **Disabled** (default): no conversation index is retained.
- **Current conversation**: only the most recently updated non-temporary conversation.
- **All non-archived conversations**: the recommended opt-in scope.
- **All conversations**: includes archived conversations.
- **Selected conversations / Exclude selected**: explicit per-conversation scope.

The index stores message IDs, timestamps, a content fingerprint, extracted task terms, and short source excerpts needed to explain a suggestion. It does not copy full transcripts into a second store. The local rule-based extractor recognises date language and commitment/action phrases. A separate optional model-assisted review can group related commitments across conversations; it is disabled by default, prefers loopback Ollama, and can use only an explicitly selected OpenRouter free model when the owner enables that route. The model review is bounded to indexed message excerpts, preserves source references, never approves suggestions, and refuses to send private conversation text to a non-loopback provider. Neither mode claims to understand every implicit commitment.

Discovery only creates a **pending suggestion**. It never creates or enables a schedule automatically. The owner must review the source, supply a date/time when unclear, and explicitly approve. Approval creates a reminder on the existing schedule engine with the selected recurrence and notification method. One-time reminders disable after delivery; recurring reminders remain enabled and advance to the next occurrence. A due reminder is recorded as a workspace activity event; browser push/email delivery still depends on separately configured notification transports, verified targets, account preferences and required database migrations.

New or edited user messages update the opted-in index incrementally without re-indexing every other conversation. The hourly worker performs full reconciliation and advances the review timestamp. The schedule worker remains bounded by the existing owner lock, emergency stop, and schedule execution target. Disabling discovery clears the derived index and marks unapproved suggestions stale. Rejected and approved decisions are retained to prevent repeated prompting.


## Automatic upstream skill checks

The hosted worker checks up to six opted-in public GitHub skill sources per hourly pass (oldest check first), and each source is checked at most once every six hours. Per-source automatic checks can be disabled in the Skill updates panel. Checks verify public repository status, SPDX license, exact latest commit, SKILL.md frontmatter and content hash; they store one bounded (20 KB maximum) pending SKILL.md per watched source for owner review. A changed source is shown as an update available and can be imported into the existing linked draft as a new inactive version. Nothing is automatically installed, activated, or executed. The panel previews the exact pending source content already pinned by the worker; the owner explicitly imports it into the linked inactive draft. An optional server-only `GITHUB_SKILL_SOURCE_TOKEN` increases GitHub API rate limits; without it the worker uses the unauthenticated public API and records rate-limit failures for later retry.


## Private model-assisted schedule review

The Schedule Centre can optionally use a local Ollama runner for semantic discovery and cross-chat relationship grouping. Enable **Use local Ollama for semantic review** only after the worker host has Ollama running on a loopback address via `LOCAL_MODEL_URL`. The worker tries `OLLAMA_MODEL` first, then up to two names in `OLLAMA_FALLBACK_MODELS`; all candidates must be served by that same local Ollama process. It never forwards private conversation excerpts to OpenAI, OpenRouter, xAI, or another cloud provider. The model-assisted review runs only at the owner-selected interval (1, 3, 6, 12, or 24 hours); failed or unavailable attempts use a 15-minute minimum retry cooldown; the next retry still waits for the next hourly worker pass. The model receives only user-authored excerpts already inside the enabled conversation scope (up to 100 recent indexed messages); assistant messages, files, and saved memories are excluded. Its output can only propose/group suggestions against supplied message IDs. It cannot invent dates, create schedules, approve suggestions, or execute actions. If all local models are unavailable or return invalid structure, deterministic rule-based discovery remains active and the model status records the failure.


## Reminder notification delivery

The hourly hosted schedule tick runs the due-schedule engine first, then invokes the existing notification delivery pass in the same authenticated request. This lets one-time reminder audit/inbox notices created by that pass enter the existing push/email delivery pipeline without adding a duplicate cron trigger. Delivery still depends on the account's notification preferences, configured transport credentials, registered targets, quiet-hour policy, and the required database migrations. If delivery fails, the schedule pass remains successful and the response reports a separate notification error; saved inbox notices remain available. The dedicated `/api/mind/notifications/tick` endpoint remains available for an independently managed higher-frequency worker if the deployment plan supports it.
