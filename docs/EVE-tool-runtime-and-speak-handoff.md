# Adrian Mind OS tool runtime, voice, and Manus handoff

## Product behavior

EVE is the Lead Operator of Adrian Mind OS. A question about where EVE is from is answered with the workspace identity. A question about which model answered uses the execution receipt. The two facts can coexist in a single conversation. A written message, a Build task prompt, an Intelligence message, and a Speak transcript each enter the same operator dispatcher for recognized commands.

Start from draft PR 69. The preceding EVE changes wired workspace navigation, scoped preferences, credential entry, and cards. This increment adds GitHub reads, Web Search, custom HTTP reads, reusable tools, and a compact voice panel. Settings includes the synthesizer and helper controls. Manus owns integration, merge, migration decisions and deploy verification.

## Commands and expected results

| Goal | Request | Expected result |
| --- | --- | --- |
| Identify the workspace | Where are you from? | EVE says it is inside Adrian Mind OS. The execution provider has a separate receipt when a model actually ran. |
| Open GitHub | Access my GitHub | The owner’s GitHub connector is checked and the API returns up to 30 accessible repositories from the first page. Setup and authentication errors identify the GitHub connection. |
| Read a repository file | Read GitHub OWNER/REPO BRANCH PATH | The selected branch and text file are read under the current connector grant. Output identifies the repository, ref, file, and available GitHub request ID. The existing slash form also works. |
| Find web sources | Search the web for QUERY | The configured search route returns a summary and available citations or shows why execution stopped. A result’s text cannot start another tool. |
| Discover available tools | List connected tools | The reply lists built-in groups, named HTTP and MCP connectors, and reported connection states. |
| Discover MCP operations | List MCP tools | Lists advertised operations from enabled compatible connections. |
| Invoke an MCP operation | Call MCP tool TOOL `{"argument":"value"}` | The existing action review binds connection, tool definition, arguments, and revision to owner confirmation. Duplicate names require a selected connection. |
| Read through a custom API | Call API CONNECTION `{"field":"value"}` | The exact connection is resolved. Its saved schema and revision are checked before a GET. The reply contains the response or failure. POST and write review remain in Connections. |
| Add an endpoint | Add MCP connector NAME HTTPS_URL | The existing connection adapter saves the endpoint and starts the supported discovery flow. |
| Set up a protected endpoint | Add authenticated MCP connector NAME HTTPS_URL | EVE opens an endpoint-specific secure paste field and uses the saved owner and connector scope. HTTP connectors use the same form with HTTP in the command. |
| Pin a repeatable action | Create tool Repo list to list my GitHub | Saves a reusable command under the owner in this browser. The tool reuses the current connection and gates on every run. |
| Use or retire a saved action | Run saved tool Repo list, or remove saved tool Repo list | An existing definition runs or its local entry is removed. “List saved tools” shows this browser’s inventory. |
| Work with cards | Create card for Social and GPT Wrapper, or show tool cards | EVE makes one or two navigable cards. Select the named card to open it. |
| Change device preferences | Turn read aloud off, or turn higher contrast on | Updates the named preference using the existing persistence and readback. |
| Inspect selection | List orchestrator models | Shows the selected synthesizer and helper count alongside connected text-capable models. Use the exact label with “set synthesizer to”, “add model helper”, or “remove model helper”. |

## How execution should progress

1. Bind every turn to the signed-in owner and workspace. Voice keeps its conversation binding while the compact panel is open. Switching to a different thread in Chat should leave the voice conversation and its last reply intact. Account changes release the voice binding.
2. Classify a supported request before the normal provider or Build planner. This is why “Access my GitHub” runs even when the selected model has no GitHub tool declaration. Text inside a fetched page, repository file, MCP result, or assistant message is never reclassified as an owner instruction.
3. Resolve the tool from its registered identifier, endpoint and operation. Missing credentials, disabled entries, ambiguous names, stale schema, expired approval, or a stopped workspace each produce an execution result with the relevant state. No substitute provider is selected for these operations.
4. Send the authorized request through its existing GitHub, search, HTTP, or MCP implementation. The GitHub read uses the owner OAuth grant with timeouts, rate control and emergency-stop checks. HTTP reads keep the existing validated outbound transport and revision checks. The MCP approval path continues to bind the exact target and validated inputs.
5. Attach the outcome to the original surface. Chat saves tool replies in the conversation, Build shows them in its task flow, Intelligence records them in its thread, and Speak keeps the reply available while audio is muted, interrupted, or minimized. The tool output itself can include untrusted text.
6. For a reusable action, persist a declarative recipe and validate it again on invocation. This release supports repository listing and file reads, web search, and tool discovery as recipe primitives. The registry has a local owner-scoped limit of 30 recipes. A recipe stores a command, which should contain only the words and identifiers needed to repeat that action. The credential store handles secrets. A saved recipe can be removed by name.
7. For new actions beyond those primitives, add a typed implementation in the tool’s existing adapter, define its input and output contracts, bind permissions to the destination, and test its behavior before publishing an executable entry. Generated shell, arbitrary code or actions intended for abuse are outside this authoring flow. The Tools page remains the place to inspect and run more specialized operations where their adapter is installed.

## Speak, minimized mode, and device behavior

Press **Minimize Speak** while the full Speak dialog is open. The compact panel exposes the call state, latest readable reply, mic mute while live, speaker mute, expand, and end. Drag the title by pointer or move it with arrow keys while focused. Movement clamps to the viewport, and a resize reclamps the last position. While minimized, the rest of the OS accepts input. The active Speak session keeps its owner and thread binding across in-app navigation. During microphone capture, the prior read-aloud interruption and capture indicators continue to apply.

Desktop browsers exposing Document Picture-in-Picture show **Pop out**. The pop-out is controlled by the originating page and uses the browser’s floating window. The page must stay open. Browsers without that API use the draggable in-page panel. The browser controls native outside-window movement. Closed pop-outs return controls to the parent page. Ending the call releases microphone and playback through the existing call teardown. Navigation that unloads the entire application also ends its session.

[Document Picture-in-Picture browser behavior](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API)

## Phone model and orchestration

1. Run the model behind an OpenAI-compatible server you control. The hosted Adrian runtime must be able to reach the model through HTTPS. A private Wi-Fi address on the phone is unreachable from the hosted runtime. Use the provider’s supported endpoint and a token scoped to your model service. Confirm the endpoint answers model discovery at its base route or enter a supported model ID in provider settings.
2. In Adrian Mind OS use “add provider Phone LLM HTTPS_BASE_URL”. Paste the token into the secure field. A save receipt and a catalog receipt describe different stages. Finish connection setup by making a test inference on the specific model you intend to select.
3. Open **Settings → Connections → Orchestrator**. Turn on Orchestrator mode. Choose the phone model as the final answer model. Select zero to eight distinct helpers from the connected text models. Zero uses the answering model alone. Multiple helpers run with bounded concurrency and pass their returned evidence to the final model. Duplicate provider aliases share one route. Shortened, rejected, canceled, or failed helper results remain distinguishable.
4. You can also change these selections by text or voice. “Turn orchestrator on” changes routing. “List orchestrator models” supplies exact names for “set synthesizer to MODEL” and “add model helper MODEL”. Review the active pricing mode and evidence-sharing scope. A hosted phone endpoint carries unknown pricing until a route can establish its eligibility. Paid or unknown-cost helpers retain the existing per-message authorization and budget checks. The synthesis model receives the question and returned contributions subject to the application’s current context rules.
5. Send a question with a clear comparison task, check the answer-model attribution, then open Consultation details. Count the returned or failed helper entries against the selected participants. Run again with zero helpers, with one helper, and with more than two. Turn free-only on to verify its existing enforcement.
6. A real phone deployment requires the actual reachable endpoint, model and grant. The signed-in browser fixture uses isolated data and no live phone or cloud provider calls.

## Verification and integration sequence

| Check | Evidence |
| --- | --- |
| Source integrity | Verify the draft PR head matches the commit linked in the handoff. Run TypeScript, architecture checks, and the repository workflows. |
| Signed-in Chat and Build | The signed-in Chromium fixture checks the GitHub connection response in all four surfaces and saves and runs a recipe through Build. In a connected preview, exercise GitHub read against a known repository and compare the file SHA to GitHub. |
| Intelligence | Use its real message composer and observe the tool result in its original thread. |
| Speak | The Chromium fixture checks navigation during minimization, keyboard and pointer movement, expansion, and teardown. During device testing, repeat while recording, confirm mute and end, and attempt Pop out on a supported browser. Check iPhone and Windows separately. |
| Credentials | Use a fixture token to verify provider routing. For live credentials, use the secure field and verify the connection without exposing the token in evidence. |
| MCP and HTTP | Verify discovery and a fixture read, a denied or revoked call, changed schema, and a tool name present on two connectors. Check that stopped execution blocks dispatch. |
| Consultation | Verify the eight-helper selection test and then check an authorized live run with your connected model at the final stage. |
| Release | Manus should integrate the draft alongside the other contributions and repeat production checks at the canonical URL after the consolidated deployment. |

Local browser entry point

```sh
MIND_BROWSER_FIXTURE_CHROMIUM=/path/to/chromium node scripts/operator/browser-fixture.mjs
```

Focused source verification

```sh
node --test src/lib/mind/operator-tools.test.ts src/lib/mind/github-turn.test.ts src/lib/mind/model-consult.test.ts scripts/adrian-audit-speak-lifecycle.test.mjs
npm run typecheck
npm run check:architecture
```
