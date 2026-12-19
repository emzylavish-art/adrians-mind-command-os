# Windows Installer Ordering and Lifecycle Audit — 2026-12-16

**Status:** Static source audit and repairs are in progress. Native Windows validation has not run. The P0 backlog item remains unchecked; this document is not evidence of a successful Windows installation.

## Scope and method

Reviewed `agent/windows/AdriansMind.nsi`, `Install-MindAgent.ps1`, `Pair-Now.ps1`, `Uninstall-MindAgent.ps1`, `Emergency-Stop.ps1`, the Windows README, the pairing-manifest route and verifier, the generated serverless agent-file copy, and existing test coverage. Added cross-platform source-contract tests for ordering, status propagation, stop behavior, and embedded-copy equality.

This is static evidence only. The current host is Linux with Node `v20.20.2`. It has no `pwsh`, `powershell`, `wine`, Docker/Podman, or `makensis`. PowerShell parsing/execution, NSIS compilation, registry/ACL behavior, process-tree termination, actual HTTP revocation, and install/uninstall execution have not been verified on Windows. No device, pairing code, production account, or live pairing request was used.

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

## Available verification

- `node scripts/embed-agent-files.mjs` — wrote the five generated serverless agent files.
- `node --test scripts/agent/windows-installer-contract.test.mjs scripts/apex-guard.test.mjs` — **16 passed, 0 failed**. These are static/source-contract tests, not PowerShell or NSIS integration tests.
- The contract test verifies signed-manifest ordering, the NSIS URL-only preflight before pairing-code persistence, uninstall helper/status ordering, local-stop-before-network ordering, and exact embedded-copy equality.
- `npm run apex:guard` — passed; all 8 changed engineering paths are covered by the task record. The touched Markdown relative-link check, task-record JSON parse, and staged whitespace check also passed.
- `npm run test` — exited `9`; the spawned Node `v20.20.2` rejected `--experimental-strip-types` (`bad option`). The repository-wide Node 22 suite and TypeScript-based pairing-manifest tests have not been rerun in this environment.
- Native disposable-Windows installation, uninstallation, emergency stop, and NSIS compilation: **not run; unavailable on this host**.

## Close-out decision

Keep the Windows installer P0 backlog item unchecked. First obtain a disposable Windows environment, compile the NSIS installer, and execute install, preflight rejection, successful pairing with a test-only service, failure after handshake, uninstallation with and without the per-user agent directory, local process termination, and offline server-revocation behavior. Exercise the post-handshake rollback paths and record exact Windows evidence before marking the item complete. Do not describe this source audit as a Windows pass.
