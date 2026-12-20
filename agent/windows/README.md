# Windows local companion (HP EliteBook)

This per-user Companion supervises the local Kimi Code CLI process in ACP mode. It does not request admin elevation, disable Defender/UAC/firewall, or expose a LAN listener.

## Prerequisites

- Windows PowerShell 5.1 or newer.
- Node.js 20 or newer available as `node`, or pass `-NodePath` with an absolute path.
- Kimi Code CLI installed and logged in on this Windows user account.
- `kimi` available on `PATH`, or pass `-KimiPath` with the absolute CLI path.
- A dashboard URL using HTTPS. HTTP is allowed only for localhost development.

Verify Kimi before pairing:

```powershell
kimi --version
kimi acp
```

The second command should wait for ACP JSON-RPC input without printing a banner. Press `Ctrl+C` after that check.

## Install

1. On the signed-in site, open Build and press Mint pairing code. The code looks like `ABCD-EFGH` and expires in five minutes.
2. For a separately built companion, run `AdriansMind-Build-Companion.exe` and paste the code. The full Windows release uses the four parts listed in the repository README. The dashboard field is already `https://adrians-mind.vercel.app`.
3. The installer copies these scripts and verifies the server-signed bundle before it writes the one-time pairing code to a temporary request file. `Pair-Now.ps1` then calls `Install-MindAgent.ps1`, which verifies the bundle again before key generation or pairing. Leave the code blank only to install the files and pair later from Start menu, Adrian's Mind, Pair this PC.

After verification, the install creates a per-user protected directory under `%LOCALAPPDATA%\MindCommandAgent`, generates the local keypair, copies and re-hashes the worker scripts, then performs the signed handshake. It writes the returned device token and local control configuration through a same-directory temporary file and atomically replaces `config.json`; only then does it register the current-user Startup entry `MindCommandLocalAgent` and launch the worker. Node.js generates the initial device key. The standalone companion uses the locally configured Node and Kimi executables.

The dashboard’s local Companion card should become Connected after the first heartbeat. The Companion polls for typed jobs every five seconds.

## Build runtime behavior

A Build request is queued as a typed `kimi-acp` job. The Companion launches:

```text
kimi acp
```

It speaks newline-delimited ACP JSON-RPC over stdin/stdout, creates one session in the approved workspace, submits the prompt, streams normalized session/tool/permission events back to Adrian OS, and posts the final result. ACP can read from the selected approved workspace. File writes use reviewed file jobs. Adrian OS can also queue bounded list/read/write file operations and owner-approved shell jobs. ACP reverse-RPC terminal requests remain denied unless they arrive through the explicit owner-approval terminal path.

No fake Connected state or fake completion is reported: if Kimi is missing, not logged in, outside the allowed workspace, stopped, or unable to complete, the job reports an error.

## Emergency stop

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\MindCommandAgent\Emergency-Stop.ps1"
```

The stop flag is written and matching per-user worker processes are terminated before any network request, so an offline dashboard cannot delay the local stop. Server credential revocation is best-effort; if the script warns that it was not confirmed, revoke credentials from the signed-in owner account. Clearing the dashboard stop requires a human dashboard action; re-pairing may be required. A new verified pairing clears the old local stop marker only after its config is safely persisted. If a later install step fails, rollback checks whether the new config reached disk. If so, it attempts a local stop before server revocation; only after local stop is confirmed does it restore the previous config and Startup value on a re-install—or remove matching new state on a first install—while leaving the stop marker set. If the new config was not persisted, it leaves prior local state untouched and attempts server revocation. If stop, revocation or restoration fails, the installer warns and manual cleanup may be needed. Run `50595517493` validated rollback/revocation but its direct-stop case had no worker. Run `50596273402` then passed the updated full smoke, including a matching inert worker terminated by the real emergency-stop helper. The defined lifecycle matrix is now natively confirmed; see the audit for case-by-case evidence and the remaining `nsExec` timeout caveat.

## Uninstall

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Uninstall-MindAgent.ps1
```

The NSIS uninstaller invokes the same per-user cleanup helper before deleting its bundled scripts. If stopping the worker, removing the current-user Startup entry, or deleting per-user state fails, the helper returns a failure and NSIS leaves its files in place so cleanup can be retried. Remote-revocation warnings do not prevent local cleanup; revoke any unconfirmed server credential from the owner account.

## Lifecycle validation (maintainers)

The Linux-safe fake dashboard is `scripts/agent/windows-installer-fixture-server.mjs`. It binds to loopback only, accepts the non-production test code `TEST-2345`, issues fake credentials, and supports manifest, handshake, and revocation failure injection. Run its cross-platform contracts with:

```sh
node --test scripts/agent/windows-installer-contract.test.mjs scripts/agent/windows-installer-fixture-server.test.mjs
```

`.github/workflows/windows-installer-validation.yml` adds a native `windows-latest` gate that compiles the NSIS installer and runs `scripts/agent/windows-installer-smoke.ps1` against a disposable profile and the loopback fixture. The smoke script stubs the installer-launched agent worker, restores the current-user Startup value, and separately starts an inert same-user PowerShell fixture worker to test emergency-stop process termination; it is for a disposable Windows runner/account only, not a user's daily machine. The first native CI run compiled NSIS but failed the Node contract step; the LF/CRLF parity fix made the next run pass Node contracts. Run `50586303013` then failed the PowerShell smoke with a generic exit code. Follow-up run `50588987493` passed NSIS compilation and Node contracts but failed at the parser step before smoke. Its redacted annotation identified unexpected tokens at `Install-MindAgent.ps1:91` and `MindAgent.ps1:34` plus a cascading unterminated string; BOM-less UTF-8 em dashes decoded through CP1252 as a smart quote. The affected punctuation is now ASCII `--`, and a regression test enforces ASCII or a UTF-8 BOM. Run `50589608186` passed the PowerShell parser but failed when the GUI-subsystem NSIS installer was invoked with `&`: `$LASTEXITCODE` was empty, so the harness did not receive the exit code. Run `50589924797` passed NSIS compilation, Node contracts, and Windows PowerShell parsing, but its disposable lifecycle-smoke step was cancelled at the 20-minute job limit without a final assertion summary or annotations; the hang point is unknown. The current harness revision replaces unbounded NSIS `Start-Process -Wait` calls with a 120-second `Process.WaitForExit` helper that reports the operation and kills its process tree on timeout, and bounds each emergency-stop CIM process query to 15 seconds. These are diagnostic safeguards, not native evidence. The README-only status update accidentally queued another native run because the previous `agent/windows/**` filter was too broad; commit `6a4a152` narrows the paths to PowerShell, MJS, and NSIS payloads. Review found the smoke test's `Get-CimInstance` mock also needed to accept `OperationTimeoutSec`; the correction is committed as `b720c3d` after the focused 24-test suite and APEX gate passed. The old README-triggered run `50590248722` hit the 20-minute job limit and was cancelled in lifecycle step 8 without an assertion summary. Corrected candidate run `50592536443` passed NSIS compilation, Node contracts, and PowerShell parsing, then failed smoke with `NSIS did not propagate the injected cleanup failure`. [NSIS error-level documentation](https://nsis.sourceforge.io/Docs/AppendixD.html) explains that a normal uninstaller self-copies and the initial process does not expose its child's exit code; the harness now stages a copy and passes `_?=$INSTDIR` so the waited process should report the real result. The `.nsi` also sets error level 2 before aborting cleanup failures and bounds its `nsExec` waits. Focused tests now pass 25/25. Run `50595071300` passed workflow steps 1–7 and progressed through silent NSIS install, injected cleanup-failure uninstall, successful uninstall, and direct local stop; it then failed on the first existing-config re-pair with `Exception calling Replace with 3 argument(s): The path is not of a legal form.` The diagnosis is Windows PowerShell 5.1 coercing `$null` to an empty string for `File.Replace`'s backup-path parameter. Both config commit and rollback-restore calls now pass `[System.Management.Automation.Language.NullString]::Value`, and the embedded agent map has been regenerated. The contract requires both calls to use this true CLR null; the focused suite passes 25/25 and the staged APEX gate passes for the three changed engineering files. Native run `50595517493` completed successfully across steps 1–8 with no annotations. Its assertions covered NSIS install, cleanup-failure and successful uninstall, successful re-pair, first-install rollback, prior config/Startup restoration, independent device/Build revocation failures, local-stop failure, invalid manifest, and rejected/lost/incomplete handshake responses. Its direct-stop case only verified the local marker and had no matching worker, so it did not prove process termination. A follow-up now launches a disposable same-user PowerShell fixture worker that only writes a readiness file and sleeps; the real emergency-stop script must terminate it within 10 seconds. Run `50596095719` failed before smoke because the worker-order contract assumed LF newlines; a CRLF simulation reproduced it and the assertion was normalized. Corrected run `50596273402` for `d76dd699` passed all eight workflow steps, including the actual worker-termination assertion, with no annotations. The P0 lifecycle audit is closed for this fixture scope; the `nsExec` inactivity-timeout caveat remains documented. `nsExec /TIMEOUT=120000` remains an inactivity timeout that resets when stdout arrives, not an absolute wall-clock limit. The smoke harness separately imposes a 120-second hard process wait/tree kill, and PowerShell HTTP requests have explicit 5/10-second timeouts. No production pairing, device, account, or endpoint is used by these tests.

## Hardening notes

- Use the exact paired dashboard HTTPS origin, or loopback HTTP for local development. The Companion refuses redirects for pairing, job polling, cancellation checks, and event and result delivery. Use the final dashboard URL when pairing.
- The Companion's dashboard policy covers its own protocol. The local Kimi or shell process follows the PC's network policy.
- The device token is bound to the local keypair fingerprint.
- `agent.manifest.json` includes `MindAgent.ps1`, `Emergency-Stop.ps1`, and `KimiAcpClient.mjs`; hashes are checked each loop.
- Kimi file access is confined to the configured allowed roots.
- Shell jobs require an owner approval record and are bounded to the approved workspace with capped output and a timeout.
- Active Kimi sessions poll for owner cancellation and terminate when cancellation is requested.
- Logs redact bearer tokens and password-like fields.
- The sandbox implementation cannot execute or validate PowerShell on the Windows machine; after installation, verify `kimi --version`, the first heartbeat, and one controlled Build prompt on that machine.

Signed device pairing and the Build job queue have separate credentials. For an owner-authorized Build companion, register this PC through the signed-in owner's `POST /api/mind/pc/register` and keep the returned agent token on this PC. Run the installer with `-EnableBuildJobs` to enter that token in a masked prompt. The pairing code still controls the signed-device heartbeat. Without Build enrollment, the device sends heartbeats only. The signed-in owner can revoke the independent job credential with `DELETE /api/mind/pc/register?agentId=<registered agent ID>`.

Updated Build companions persist a receipt before accepting a job. After a connection loss they resend any recorded result. If a worker stopped before recording an outcome, inspect the file on the original PC before issuing a new operation.
