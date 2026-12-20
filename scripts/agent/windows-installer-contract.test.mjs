import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const embeddedSource = read("src/lib/mind/pairing/agent-file-text.ts");
const embeddedMatch = embeddedSource.match(/export const AGENT_FILE_TEXT: Record<string, string> = (\{[\s\S]*\});\s*$/);
assert.ok(embeddedMatch, "generated embedded-agent map is missing or malformed");
const AGENT_FILE_TEXT = JSON.parse(embeddedMatch[1]);
const INSTALL = read("agent/windows/Install-MindAgent.ps1");
const UNINSTALL = read("agent/windows/Uninstall-MindAgent.ps1");
const STOP = read("agent/windows/Emergency-Stop.ps1");
const NSIS = read("agent/windows/AdriansMind.nsi");
const PAIRING_SERVER = read("src/lib/mind/pairing/pairing.server.ts");
const PC_REGISTER = read("src/routes/api/mind/pc/register.ts");
const INTEGRITY = read("src/lib/mind/pairing/integrity.ts");
const PAIR_NOW = read("agent/windows/Pair-Now.ps1");
const WINDOWS_FIXTURE = read("scripts/agent/windows-installer-fixture-server.mjs");
const WINDOWS_SMOKE = read("scripts/agent/windows-installer-smoke.ps1");
const WINDOWS_WORKFLOW = read(".github/workflows/windows-installer-validation.yml");
const GITATTRIBUTES = read(".gitattributes");

function indexOfOrFail(text, fragment, label = fragment) {
  const index = text.indexOf(fragment);
  assert.notEqual(index, -1, `missing ${label}`);
  return index;
}

test("signed bundle verification precedes key generation, pairing, config, and startup", () => {
  const manifestFetch = indexOfOrFail(INSTALL, "Invoke-RestMethod -Method Get -Uri $manifestUri");
  const localHashCompare = indexOfOrFail(INSTALL, "$localHashes[$name] -ne $expected.ToLowerInvariant()");
  const signatureVerify = indexOfOrFail(INSTALL, "$verified = Invoke-RestMethod -Method Post -Uri $verifyUri");
  const verifyOnlyExit = indexOfOrFail(INSTALL, "if ($VerifyOnly) {");
  const nodeCheck = indexOfOrFail(INSTALL, "Get-Command $NodePath");
  const rootAcl = indexOfOrFail(INSTALL, "Set-UserOnlyAcl $AgentRoot");
  const priorConfigAcl = indexOfOrFail(INSTALL, "Set-UserOnlyAcl $ConfigPath");
  const keyGeneration = indexOfOrFail(INSTALL, "$keyScript | & $NodePath");
  const configSnapshot = indexOfOrFail(INSTALL, "$originalConfigContent = Get-Content -Raw -LiteralPath $ConfigPath");
  const startupSnapshot = indexOfOrFail(INSTALL, "$originalStartupValue = [string]$originalStartupProperty.Value");
  const handshake = indexOfOrFail(INSTALL, "Invoke-RestMethod -Method Post -Uri $HandshakeUri");
  const responseValidation = indexOfOrFail(INSTALL, "[string]::IsNullOrWhiteSpace([string]$resp.deviceId)");
  const configWrite = indexOfOrFail(INSTALL, "Set-Content -LiteralPath $ConfigTempPath");
  const configReplace = indexOfOrFail(INSTALL, "[System.IO.File]::Replace($ConfigTempPath, $ConfigPath, [System.Management.Automation.Language.NullString]::Value)");
  const configCommit = indexOfOrFail(INSTALL, "$configCommitted = $true");
  const configAcl = INSTALL.indexOf("Set-UserOnlyAcl $ConfigPath", configCommit);
  assert.notEqual(configAcl, -1, "config ACL hardening must follow the committed write");
  const clearStopFlag = indexOfOrFail(INSTALL, "Remove-Item -LiteralPath $FlagPath -Force -ErrorAction Stop");
  const startup = indexOfOrFail(INSTALL, "Set-ItemProperty -Path $runKey");
  const launch = indexOfOrFail(INSTALL, "Start-Process -FilePath \"powershell.exe\"");
  const rollback = indexOfOrFail(INSTALL, "# Roll back a successful pairing if any subsequent local install step fails.");
  const localRollbackStop = indexOfOrFail(INSTALL, "& $StopScript -ReturnToCaller -LocalOnly");
  const deviceRollback = indexOfOrFail(INSTALL, "$rollbackResponse = Invoke-RestMethod");
  const buildRollback = indexOfOrFail(INSTALL, "$jobRollback = Invoke-RestMethod");
  const stateRestore = indexOfOrFail(INSTALL, "if ($newConfigPersisted -and $localStopConfirmed) {");
  const previousStartupRestore = indexOfOrFail(INSTALL, "Set-ItemProperty -LiteralPath $runKey -Name $StartupName -Value $originalStartupValue");
  const previousConfigRestore = indexOfOrFail(INSTALL, "[System.IO.File]::WriteAllText($ConfigTempPath, $originalConfigContent, [System.Text.Encoding]::UTF8)");

  assert.ok(manifestFetch < localHashCompare);
  assert.ok(localHashCompare < signatureVerify);
  assert.ok(signatureVerify < verifyOnlyExit);
  assert.ok(verifyOnlyExit < nodeCheck);
  assert.ok(nodeCheck < rootAcl);
  assert.ok(rootAcl < priorConfigAcl);
  assert.ok(priorConfigAcl < keyGeneration);
  assert.ok(keyGeneration < configSnapshot);
  assert.ok(configSnapshot < startupSnapshot);
  assert.ok(startupSnapshot < handshake);
  assert.ok(handshake < responseValidation);
  assert.ok(responseValidation < configWrite);
  assert.ok(configWrite < configReplace);
  assert.ok(configReplace < configCommit);
  assert.ok(configCommit < configAcl);
  assert.ok(configAcl < clearStopFlag);
  assert.ok(clearStopFlag < startup);
  assert.ok(startup < launch);
  assert.ok(launch < rollback);
  assert.ok(rollback < localRollbackStop);
  assert.ok(localRollbackStop < deviceRollback);
  assert.ok(deviceRollback < buildRollback);
  assert.ok(buildRollback < stateRestore);
  assert.ok(stateRestore < previousStartupRestore);
  assert.ok(previousStartupRestore < previousConfigRestore);
  assert.ok(INSTALL.includes("if ($rollbackJobToken -and -not [string]::Equals([string]$rollbackJobToken, [string]$originalConfigJobToken, [StringComparison]::Ordinal)) {"));
  assert.ok(INSTALL.includes("$restorePreviousConfig = [string]::Equals([string]$savedConfig.tokenId, [string]$resp.tokenId, [StringComparison]::Ordinal)"));
  assert.match(INSTALL, /ConvertTo-Json -Depth 8 \| Set-Content -LiteralPath \$ConfigTempPath/);
  assert.equal((INSTALL.match(/\[System\.IO\.File\]::Replace\(\$ConfigTempPath, \$ConfigPath, \[System\.Management\.Automation\.Language\.NullString\]::Value\)/g) ?? []).length, 2, "both config commit and rollback must pass a true CLR null backup path under PowerShell 5.1");
  assert.doesNotMatch(INSTALL, /\[System\.IO\.File\]::Replace\(\$ConfigTempPath, \$ConfigPath, \$null\)/);
  assert.match(INSTALL, /\[System\.Security\.Principal\.WindowsIdentity\]::GetCurrent\(\)\.Name/);
  assert.ok(indexOfOrFail(INSTALL, "Read-Host \"Enter the separate Build agent token") < keyGeneration);
});

test("NSIS verifies before writing the pairing code or launching Pair-Now", () => {
  const firstRequestOpen = indexOfOrFail(NSIS, 'FileOpen $0 "$INSTDIR\\pair-request.txt" w');
  const verifyInvocation = indexOfOrFail(NSIS, "Install-MindAgent.ps1\" -VerifyOnly");
  const pairingCodeWrite = indexOfOrFail(NSIS, 'FileWrite $0 "$PairingCode$\\r$\\n"');
  const pairNowLaunch = indexOfOrFail(NSIS, 'Pair-Now.ps1\"\'');
  const preflightRequest = NSIS.slice(firstRequestOpen, verifyInvocation);
  assert.ok(preflightRequest.includes(String.raw`FileWrite $0 "$DashboardUrl$\r$\n"`));
  assert.ok(!preflightRequest.includes("$PairingCode"));
  assert.ok(firstRequestOpen < verifyInvocation);
  assert.ok(verifyInvocation < pairingCodeWrite);
  assert.ok(pairingCodeWrite < pairNowLaunch);
  assert.match(NSIS, /Delete "\$INSTDIR\\pair-request\.txt"\s+DetailPrint "Pairing script exit code:/);
});

test("NSIS runs cleanup and checks its exit status before deleting bundled helpers", () => {
  const uninstallStart = indexOfOrFail(NSIS, 'Section "Uninstall"');
  const uninstallEnd = NSIS.indexOf("SectionEnd", uninstallStart);
  assert.notEqual(uninstallEnd, -1);
  const section = NSIS.slice(uninstallStart, uninstallEnd);
  const invokeCleanup = indexOfOrFail(section, "Uninstall-MindAgent.ps1");
  const popResult = indexOfOrFail(section, "Pop $PairResult");
  const statusCheck = indexOfOrFail(section, '${If} $PairResult != "0"');
  const abort = indexOfOrFail(section, "Abort");
  const firstDelete = indexOfOrFail(section, 'Delete "$INSTDIR\\DesktopControl.ps1"');
  assert.ok(invokeCleanup < popResult);
  assert.ok(popResult < statusCheck);
  assert.ok(statusCheck < abort);
  assert.ok(abort < firstDelete);
  const boundedExecs = NSIS.match(/nsExec::ExecToLog \/TIMEOUT=120000/g) ?? [];
  assert.equal(boundedExecs.length, 3, "verify, pair, and uninstall PowerShell calls must have bounded nsExec waits");
  assert.match(section, /SetErrorLevel 2\s+MessageBox MB_OK\|MB_ICONSTOP/);
  assert.match(section, /MessageBox MB_OK\|MB_ICONSTOP/);
});

test("every NSIS message box has a default response for silent execution", () => {
  const messages = NSIS.match(/^\s*MessageBox\b[^\r\n]*$/gm) ?? [];
  assert.ok(messages.length > 0, "installer and uninstaller should retain their user-facing failure messages");
  for (const message of messages) {
    assert.match(message, /\/SD IDOK(?:\s|$)/, `silent NSIS MessageBox must not block: ${message}`);
  }
  assert.match(NSIS, /SetErrorLevel 2\s+MessageBox MB_OK\|MB_ICONSTOP [^\r\n]*\/SD IDOK\s+Abort/);
  assert.doesNotMatch(WINDOWS_SMOKE, /["']\/SD=IDOK["']/, "MessageBox /SD is script syntax, not a silent process argument");
});

test("PowerShell uninstall stops first and fails visibly on incomplete local cleanup", () => {
  const stop = indexOfOrFail(UNINSTALL, "& $stopScript");
  const removeStartup = indexOfOrFail(UNINSTALL, "Remove-ItemProperty -LiteralPath $runKey");
  const removeRoot = indexOfOrFail(UNINSTALL, "Remove-Item -LiteralPath $AgentRoot -Recurse -Force");
  assert.ok(stop < removeStartup);
  assert.ok(removeStartup < removeRoot);
  assert.match(UNINSTALL, /& \$stopScript -ReturnToCaller/);
  assert.match(UNINSTALL, /\$ErrorActionPreference = "Stop"/);
  assert.match(UNINSTALL, /throw "The current-user startup entry could not be removed\."/);
  assert.match(UNINSTALL, /throw "Per-user agent data remains/);
  assert.match(UNINSTALL, /exit 1/);
  assert.match(UNINSTALL, /exit 0/);
});

test("emergency stop writes its local flag and kills the matching process before network revocation", () => {
  const localFlag = indexOfOrFail(STOP, "Set-Content -LiteralPath $FlagPath");
  const processQuery = indexOfOrFail(STOP, "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\"");
  const kill = indexOfOrFail(STOP, "taskkill.exe /PID");
  const boundedCimQueries = STOP.match(/Get-CimInstance Win32_Process[^\n]*-OperationTimeoutSec 15/g) ?? [];
  assert.equal(boundedCimQueries.length, 3, "every local process query must have a bounded CIM timeout");
  const localOnlyGate = indexOfOrFail(STOP, "if (-not $LocalOnly -and (Test-Path -LiteralPath $ConfigPath");
  const remoteCall = indexOfOrFail(STOP, "Invoke-RestMethod");
  assert.ok(localFlag < processQuery);
  assert.ok(processQuery < kill);
  assert.ok(kill < localOnlyGate);
  assert.ok(localOnlyGate < remoteCall);
  assert.match(STOP, /IndexOf\(\$AgentScript, \[StringComparison\]::OrdinalIgnoreCase\)/);
  assert.match(STOP, /\/T \/F/);
  assert.match(STOP, /if \(\$ReturnToCaller\) \{ throw \}/);
  assert.match(STOP, /exit 1/);
  assert.match(STOP, /if \(-not \$ReturnToCaller\) \{ exit 0 \}/);
});

test("post-handshake rollback calls the pairing stop and Build self-unregister contracts", () => {
  const serverStopStart = indexOfOrFail(PAIRING_SERVER, "export async function handleEmergencyStop");
  const serverStopEnd = indexOfOrFail(PAIRING_SERVER, "export async function handleClearEmergencyStop");
  const serverStop = PAIRING_SERVER.slice(serverStopStart, serverStopEnd);
  const selfDeleteStart = indexOfOrFail(PC_REGISTER, "DELETE: async ({ request }) => {");
  const selfDeleteEnd = indexOfOrFail(PC_REGISTER, "POST: async ({ request }) => {");
  const selfDelete = PC_REGISTER.slice(selfDeleteStart, selfDeleteEnd);

  assert.ok(INSTALL.includes('$rollbackUri = $dashboardOrigin + "/api/mind/pairing/stop"'));
  assert.match(INSTALL, /\$rollbackBody = @\{ token = \$resp\.token \} \| ConvertTo-Json/);
  assert.match(INSTALL, /-Method Post -Uri \$rollbackUri -Body \$rollbackBody -ContentType "application\/json"/);
  assert.match(INSTALL, /if \(-not \$rollbackResponse\.ok\) \{ throw/);
  assert.match(serverStop, /const deviceToken = typeof body\.token === "string" \? body\.token : ""/);
  assert.match(serverStop, /engageDeviceEmergencyStop\(\{[\s\S]*?deviceToken,[\s\S]*?\}\)/);
  assert.match(serverStop, /return json\(\{ ok: true, deviceId: result\.deviceId, killed: true \}\)/);

  assert.ok(INSTALL.includes('$jobRollbackUri = $dashboardOrigin + "/api/mind/pc/register?self=1"'));
  assert.match(INSTALL, /-Method Delete -Uri \$jobRollbackUri -Headers @\{ Authorization = "Bearer \$rollbackJobToken" \}/);
  assert.match(INSTALL, /if \(-not \$jobRollback\.ok\) \{ throw/);
  assert.match(selfDelete, /query\.get\("self"\) === "1"/);
  assert.match(selfDelete, /findAgentByToken\(bearer\)/);
  assert.match(selfDelete, /unregisterAgent\(agent\.ownerId, agent\.id\)/);
});

test("disposable Windows lifecycle workflow uses a Pair-Now-compatible loopback fixture and injected failures", () => {
  assert.match(WINDOWS_FIXTURE, /server\.listen\(0, "127\.0\.0\.1"/);
  assert.match(WINDOWS_FIXTURE, /const TEST_PAIRING_CODE = "TEST-2345"/);
  assert.match(GITATTRIBUTES, /agent\/windows\/\*\.ps1 text eol=lf/);
  assert.match(GITATTRIBUTES, /agent\/windows\/\*\.mjs text eol=lf/);
  assert.ok(INTEGRITY.includes('return `mind-agent-manifest|v=${manifest.version}|${lines.join("|")}`;'));
  assert.match(PAIR_NOW, /\^\[ABCDEFGHJKLMNPQRSTUVWXYZ23456789\]\{4\}-\[ABCDEFGHJKLMNPQRSTUVWXYZ23456789\]\{4\}\$/);
  assert.match("TEST-2345", /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
  assert.match(WINDOWS_FIXTURE, /body\.code !== TEST_PAIRING_CODE/);
  assert.match(WINDOWS_FIXTURE, /manifest-signature-invalid/);
  assert.match(WINDOWS_FIXTURE, /handshake-response-lost/);
  assert.doesNotMatch(WINDOWS_FIXTURE, /adrians-mind\.vercel\.app/i);
  assert.match(WINDOWS_SMOKE, /function global:Start-Process/);
  assert.match(WINDOWS_SMOKE, /function Invoke-WaitedProcess[\s\S]*?Start-Process -FilePath \$FilePath[\s\S]*?-PassThru[\s\S]*?WaitForExit\(\$TimeoutSeconds \* 1000\)[\s\S]*?\$process\.ExitCode/);
  assert.match(WINDOWS_SMOKE, /TimeoutSeconds = 120/);
  assert.match(WINDOWS_SMOKE, /taskkill\.exe \/PID \$processId \/T \/F/);
  assert.match(WINDOWS_SMOKE, /Invoke-WaitedProcess -FilePath \$CompiledInstallerPath[\s\S]*?-Operation "NSIS silent install"/);
  assert.match(WINDOWS_SMOKE, /function Invoke-StagedUninstall[\s\S]*?Copy-Item -LiteralPath \$sourceUninstaller[\s\S]*?_\?=\$InstallDirectory/);
  assert.match(WINDOWS_SMOKE, /Invoke-StagedUninstall -InstallDirectory \$nsisInstallPath -Operation "NSIS cleanup-failure uninstall"/);
  assert.match(WINDOWS_SMOKE, /Invoke-StagedUninstall -InstallDirectory \$nsisInstallPath -Operation "NSIS successful uninstall"/);
  assert.doesNotMatch(WINDOWS_SMOKE, /& \$CompiledInstallerPath \/S/);
  assert.match(WINDOWS_SMOKE, /function global:Get-CimInstance/);
  assert.match(WINDOWS_SMOKE, /param\(\[string\]\$ClassName, \[string\]\$Filter, \[int\]\$OperationTimeoutSec\)/);
  assert.match(WINDOWS_SMOKE, /both-revokes-fail/);
  assert.match(WINDOWS_SMOKE, /handshake-response-lost/);
  assert.match(WINDOWS_SMOKE, /-ReturnToCaller -LocalOnly/);
  assert.match(WINDOWS_SMOKE, /Set-Content -LiteralPath '\$workerReadyLiteral' -Value 'ready'/);
  assert.ok(WINDOWS_SMOKE.includes("while (`$true) { Start-Sleep -Seconds 1 }"), "the native stop test must use a harmless non-network fixture process");
  const smokeForOrdering = WINDOWS_SMOKE.replace(/\r\n/g, "\n");
  const workerStart = indexOfOrFail(smokeForOrdering, '$StopTestWorkerProcess = Start-Process -FilePath $WorkerPowerShell');
  const workerStop = indexOfOrFail(smokeForOrdering, '& $EmergencyStopScript -ReturnToCaller -LocalOnly');
  const workerExitCheck = indexOfOrFail(smokeForOrdering, '$StopTestWorkerProcess.WaitForExit(10000)');
  const workerMocks = smokeForOrdering.indexOf("\n  Install-TestMocks\n", workerStop);
  assert.ok(workerMocks !== -1 && workerStart < workerStop && workerStop < workerExitCheck && workerExitCheck < workerMocks, "the live fixture worker must be stopped before rollback mocks are installed");
  assert.match(WINDOWS_SMOKE, /emergency stop did not terminate the disposable matching PowerShell worker/);
  assert.match(WINDOWS_WORKFLOW, /"on":/);
  assert.match(WINDOWS_WORKFLOW, /"\.gitattributes"/);
  assert.match(WINDOWS_WORKFLOW, /"agent\/windows\/\*\.ps1"/);
  assert.match(WINDOWS_WORKFLOW, /"agent\/windows\/\*\.mjs"/);
  assert.match(WINDOWS_WORKFLOW, /"agent\/windows\/\*\.nsi"/);
  assert.doesNotMatch(WINDOWS_WORKFLOW, /"agent\/windows\/\*\*"/);
  assert.match(WINDOWS_WORKFLOW, /actions\/checkout@v7/);
  assert.match(WINDOWS_WORKFLOW, /actions\/setup-node@v7/);
  assert.match(WINDOWS_WORKFLOW, /pull_request:/);
  assert.match(WINDOWS_WORKFLOW, /cancel-in-progress: false/);
  assert.match(WINDOWS_WORKFLOW, /runs-on: windows-latest/);
  assert.match(WINDOWS_WORKFLOW, /makensis/);
  assert.match(WINDOWS_WORKFLOW, /Parse Windows PowerShell scripts/);
  assert.match(WINDOWS_WORKFLOW, /Parser\]::ParseFile/);
  assert.match(WINDOWS_WORKFLOW, /::error title=Windows PowerShell parser failure/);
  assert.match(WINDOWS_WORKFLOW, /::error title=Windows installer smoke failure/);
  assert.match(WINDOWS_WORKFLOW, /windows-installer-smoke\.ps1/);
  assert.match(WINDOWS_WORKFLOW, /permissions:\s+contents: read/);
  assert.doesNotMatch(WINDOWS_WORKFLOW, /secrets\.|deploy|publish/i);
});

test("Windows PowerShell 5.1 payloads remain ASCII when saved without a UTF-8 BOM", () => {
  const paths = readdirSync(join(ROOT, "agent/windows"))
    .filter((name) => name.endsWith(".ps1"))
    .map((name) => `agent/windows/${name}`);
  paths.push("scripts/agent/windows-installer-smoke.ps1");

  for (const path of paths) {
    const source = read(path);
    const hasUtf8Bom = source.charCodeAt(0) === 0xfeff;
    assert.ok(hasUtf8Bom || !/[^\x00-\x7F]/.test(source), `${path} must remain ASCII or use a UTF-8 BOM`);
  }
});

test("generated serverless agent text exactly matches the Windows source files", () => {
  for (const [name, source] of Object.entries(AGENT_FILE_TEXT)) {
    assert.equal(source, read(`agent/windows/${name}`), name);
  }
});
