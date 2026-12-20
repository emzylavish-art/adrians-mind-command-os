# Windows Installer Ordering and Lifecycle Audit — 2026-12-16

**Status:** Static source audit and repairs are in progress. Native Windows run `50589924797` is in progress on the disposable smoke harness fix; earlier native runs failed before completing lifecycle validation. No full native lifecycle pass has been reviewed. The P0 backlog item remains unchecked; this document is not evidence of a successful Windows installation.

## Scope and method

Reviewed `agent/windows/AdriansMind.nsi`, `Install-MindAgent.ps1`, `Pair-Now.ps1`, `Uninstall-MindAgent.ps1`, `Emergency-Stop.ps1`, the Windows README, the pairing-manifest route and verifier, the generated serverless agent-file copy, and existing test coverage. Added cross-platform source-contract and fake-dashboard tests, plus a disposable-Windows PowerShell smoke harness and CI workflow for NSIS compile/install/uninstall and injected pairing/rollback failures.

Linux-side source/fixture tests have run, but native Windows behavior remains unverified. The current host is Linux with Node `v20.20.2`; it has no `pwsh`, `powershell`, `wine`, Docker/Podman, or `makensis`. PowerShell parsing/execution, NSIS compilation, registry/ACL behavior, process-tree termination, and install/uninstall execution have not been verified on Windows. Only the fake `TEST-2345` code and test-only tokens were used against the loopback fixture; no real device, production pairing code/account/endpoint, live pairing request, or deployment was used.

## Findings and changes

### Signed-manifest ordering and pairing-code handling

Before the changes, `Install-MindAgent.ps1` generated the device keypair, sent the pairing code to the handshake endpoint, and wrote configuration before fetching and verifying the signed agent manifest. The NSIS installer also wrote the pairing code to `pair-request.txt` before any manifest check.

The installer now runs a `-VerifyOnly` preflight before writing the pairing code. NSIS temporarily writes only the dashboard URL, invokes the preflight, and removes that URL request. Only after the signed manifest and all five bundled-file hashes pass does NSIS create a request containing the one-time pairing code. The request file is deleted after `Pair-Now.ps1` returns, and file-write failures abort instead of continuing with a stale request.

The normal `Install-MindAgent.ps1` path repeats the signed-manifest verification before checking Node, generating keys, performing the handshake, persisting configuration, or registering startup. It copies the three worker files into the per-user directory and verifies their installed hashes before pairing. The serverless embedded copy was regenerated from the five signed source files and is checked byte-for-byte by the new contract test.

This integrity flow still depends on trusting the distributed NSIS/bootstrap code to perform the preflight. The server manifest does not Authenticode-sign the NSIS executable, and a maliciously replaced bootstrap could skip its own check. The change enforces order for the repository's current code; it does not establish an independent trust anchor for an unsigned installer package.

### Configuration generation and partial installation

The per-user agent directory now has an explicit current-user ACL before key generation; existing config, key, temporary-config, and copied worker files have inherited/explicit ACLs reset and are restricted to the current Windows identity. The optional Build-agent token is requested before the pairing handshake, avoiding a newly paired device if the user cancels that prompt. Configuration JSON is serialized with explicit depth `8`, written to a same-directory temporary file, restricted to the current Windows identity, and moved/replaced only after serialization succeeds. Startup registration remains after configuration persistence.

Static partial-install behavior:

- A failed manifest preflight leaves the package files/shortcuts installed, but does not write the pairing code, generate a device key, create agent configuration, or register startup. The user can retry from the Start menu.
- A failure before the handshake can leave a per-user directory, keypair, copied worker files, or manifest; it does not create a paired configuration or startup entry. The standalone uninstaller is the cleanup path.
- **Rollback added, still unverified:** the installer snapshots the previous config and Startup value in memory before handshake, validates that the successful response contains device credentials, and then writes the new config. If a later local step fails, it detects whether the new config reached disk; only then does it attempt a local-only stop before remote rollback. It revokes the new device token and revokes a supplied Build token unless it is the same token already present in the previous config. After a confirmed local stop, it restores the previous config/Startup value when available, or removes the matching new state on first install; the emergency-stop marker remains set. If local stop, remote revocation, or restoration fails—or the response is lost after server-side pairing—the warning directs the owner to manual revocation/cleanup. The snapshot stays in memory only. This is best-effort, not a Windows-verified transaction; the P0 item stays open until failure and re-pair paths are exercised on Windows.

The Windows PowerShell 5.1 behavior of the atomic file replacement and resulting ACLs remains unverified. Failures after a successful configuration write, especially startup registration or `Start-Process`, also require an actual Windows test.

### NSIS uninstall and PowerShell cleanup

The NSIS Uninstall section now runs `Uninstall-MindAgent.ps1` before deleting any bundled helper. It checks the child process exit code and displays a blocking message/aborts the NSIS uninstall on failure, leaving the package files available for a retry.

When `%LOCALAPPDATA%\MindCommandAgent` exists, the PowerShell uninstaller invokes the emergency-stop helper first (falling back to the packaged copy if needed), then removes and verifies the current-user Run entry and per-user directory. If the agent directory is already absent, it still removes any leftover Run entry. It returns an explicit nonzero exit on incomplete local cleanup.

Remote revocation is best-effort: if the dashboard is unreachable or returns a failure, the emergency-stop script still establishes the local stop flag and terminates the process tree first, then warns. Local cleanup can complete after that warning, so any unconfirmed server credential must be revoked from the signed-in owner account. The NSIS child-exit behavior and abort UI have not been compiled or exercised with NSIS.

### Emergency stop

The stop script now writes `EMERGENCY_STOP`, finds only `powershell.exe` processes whose command line matches this user's installed `MindAgent.ps1`, terminates their process trees with `taskkill /T /F`, and confirms no matching process remains before attempting network calls. Local failures return nonzero; server revocation failure remains a warning after the local stop has succeeded. This sequencing avoids a network timeout delaying local termination.

The script's WMI/CIM visibility, command-line matching, `taskkill` exit behavior, and Windows PowerShell exit codes have not been runtime-tested.

## Deterministic fixture and Windows gate

`scripts/agent/windows-installer-fixture-server.mjs` is a fake dashboard that binds only to `127.0.0.1` on an ephemeral port. It signs the repository's current Windows file hashes with an embedded **test-only** HMAC key, verifies submitted hashes, accepts only the Pair-Now-format code `TEST-2345`, issues conspicuously fake device credentials, and counts revoke attempts without retaining tokens. Its modes inject invalid manifest signatures, rejected handshakes, a server-accepted handshake whose response is lost, a successful response missing its token, and independent device/Build revoke failures. It never calls production routes or uses a production credential.

`.gitattributes` now forces LF checkouts for the hash-signed `agent/windows/*.ps1` and `agent/windows/*.mjs` payloads. The Windows runner's first Node contract attempt exposed a cross-platform line-ending risk: local CRLF simulation reproduced the embedded-file parity failure. The fixture contracts now assert LF bytes, the APEX classifier now treats `.gitattributes` as gated engineering configuration, and the workflow has been updated to current major versions of checkout/setup-node actions. The initial native run compiled NSIS successfully but failed in the Node-contract step before the PowerShell smoke step; [run 50585788513](https://github.com/emzylavish-art/adrians-mind-command-os/actions/runs/50585788513). Raw Actions logs were not accessible here, so CRLF is a strong reproduced cause, not a verified diagnosis; the next run must confirm the fix.

`scripts/agent/windows-installer-smoke.ps1` is intended only for a disposable Windows account/runner. It starts that loopback fixture, snapshots and restores the current user's Startup registry value, isolates `%LOCALAPPDATA%`/`%USERPROFILE%` under a temporary folder, and replaces the worker `Start-Process` launch with a test function. It exercises the actual installer scripts with test-only credentials, checks rollback and state restoration, and runs the compiled NSIS installer/uninstaller including an injected cleanup-failure case. It does **not** launch the agent worker, pair a real device, or test the production service.

`.github/workflows/windows-installer-validation.yml` adds a Windows-hosted gate that installs NSIS, compiles `AdriansMind.nsi`, runs the Node fixture contracts, and invokes the PowerShell lifecycle harness on relevant changes. The first code-push run was canceled when the follow-up documentation push queued another run. Run `50586303013` installed NSIS, compiled the installer, and passed Node contracts after the LF fix, but its PowerShell smoke failed with only a generic exit-code annotation. Run `50588987493` also compiled NSIS and passed Node contracts, then failed at the parser step before smoke; diagnostics in `50589310770` traced that to em dashes inside BOM-less UTF-8 PowerShell strings, decoded as CP1252 smart quotes. The affected strings/comments are now ASCII and a regression test enforces ASCII or UTF-8 BOM. Run `50589608186` then passed the parser but failed immediately at the NSIS install exit assertion: `$LASTEXITCODE` was blank because the GUI-subsystem installer was invoked with `&`. The smoke harness now uses `Start-Process -Wait -PassThru` and `.ExitCode` for NSIS install and both uninstall invocations. The complete native lifecycle still needs another run and review before the P0 can close.

## Available verification

- `node --test scripts/agent/windows-installer-contract.test.mjs scripts/agent/windows-installer-fixture-server.test.mjs` — **13 passed, 0 failed** on Linux. This verifies source ordering, embedded-file parity, loopback fixture signatures/hashes, fixed Pair-Now-compatible code, handshake and revocation failure modes, and safety assertions. It does not parse or execute PowerShell or compile NSIS.
- The focused Node tests plus `scripts/apex-guard.test.mjs` — **23 passed, 0 failed**; `npm run apex:guard` — passed for the five staged engineering files.
- `node --check` on the three modified/new Node test/fixture files — passed; staged whitespace and task-record JSON checks passed.
- GitHub Actions run `50585788513` on `windows-latest` successfully installed NSIS and compiled `AdriansMind.nsi`, but the Node contract step failed; its earlier predecessor was canceled by the concurrency policy. Raw logs were sign-in-gated, and a local CRLF reproduction identified embedded-copy parity as the likely cause.
- Rerun `50586303013` installed NSIS, compiled the installer, and passed Node contracts after the LF fix, but the PowerShell smoke step failed with a generic exit-code annotation. The raw log remained sign-in-gated.
- Follow-up `50588987493` installed NSIS, compiled the installer, and passed Node contracts, but the Windows PowerShell parser step failed and lifecycle smoke was skipped. Run `50589310770` emitted a redacted parser annotation: `Install-MindAgent.ps1:91` and `MindAgent.ps1:34` had unexpected token `refusing`; `MindAgent.ps1:112` reported a missing string terminator, with cascading brace errors. These lines used an em dash in BOM-less UTF-8 PowerShell source. The diagnostic run confirms that the parser step exposed useful details; the ASCII/embedded-source fix below is waiting for another native run.
- Commit `56012bfb5cd7c68c1c748ee030691091fbc4fb23` replaced the PowerShell em dashes with ASCII `--`, regenerated embedded serverless text, and added the ASCII/BOM contract. Its native run `50589608186` passed PowerShell parsing but failed at the first smoke assertion because `$LASTEXITCODE` was blank after invoking the GUI NSIS installer with `&`; no lifecycle cases ran. The harness now waits for NSIS setup/uninstall processes and reads `.ExitCode` via `Start-Process -Wait -PassThru`.
- After that harness fix, the focused suite passed **24/24**, workflow YAML/APEX JSON parsed, staged whitespace passed, and `npm run apex:guard` covered exactly two engineering files. Commit `35221c620463c353364075bf6549f27056df787a` was pushed without force and remote-verified. At last status check, run `50589924797` had passed NSIS install/compile, Node contracts, and PowerShell parsing; the disposable Windows lifecycle smoke step was still in progress, with no annotations and no final outcome yet. On this Linux host, Node `v20.20.2` is available, but no `pwsh`, Windows PowerShell, `makensis`, Wine, Docker, or Podman is installed.
- Earlier focused pairing emergency-stop/handshake tests via a temporary TypeScript transpile loader — **11 passed, 0 failed**. These do not exercise the PowerShell/NSIS lifecycle.
- `npm run test` — previously exited `9`; the spawned Node `v20.20.2` rejected `--experimental-strip-types` (`bad option`). The repository-wide Node 22 suite remains unavailable through that command in this environment.
- No real device or production pairing code, account, endpoint, or deployment was used. The fixture's fake code and test tokens are not production credentials.

## Close-out decision

Keep the Windows installer P0 backlog item unchecked. The ASCII fix resolved parser errors, but run `50589608186` failed on the empty NSIS GUI exit-code check before testing lifecycle behavior. The `Start-Process -Wait -PassThru` harness fix passed local tests and the staged APEX gate, was pushed without force as `35221c620463c353364075bf6549f27056df787a`, and run `50589924797` is in progress. Review parser success and every install/uninstall, stop, re-pair, rollback, revoke-failure, invalid-manifest, and handshake-failure case before closing the P0.
