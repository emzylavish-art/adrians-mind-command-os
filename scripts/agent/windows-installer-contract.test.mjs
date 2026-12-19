import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  const handshake = indexOfOrFail(INSTALL, "Invoke-RestMethod -Method Post -Uri $HandshakeUri");
  const configWrite = indexOfOrFail(INSTALL, "Set-Content -LiteralPath $ConfigTempPath");
  const configReplace = indexOfOrFail(INSTALL, "[System.IO.File]::Replace($ConfigTempPath, $ConfigPath, $null)");
  const configAcl = INSTALL.lastIndexOf("Set-UserOnlyAcl $ConfigPath");
  const startup = indexOfOrFail(INSTALL, "Set-ItemProperty -Path $runKey");
  const launch = indexOfOrFail(INSTALL, "Start-Process -FilePath \"powershell.exe\"");

  assert.ok(manifestFetch < localHashCompare);
  assert.ok(localHashCompare < signatureVerify);
  assert.ok(signatureVerify < verifyOnlyExit);
  assert.ok(verifyOnlyExit < nodeCheck);
  assert.ok(nodeCheck < rootAcl);
  assert.ok(rootAcl < priorConfigAcl);
  assert.ok(priorConfigAcl < keyGeneration);
  assert.ok(keyGeneration < handshake);
  assert.ok(handshake < configWrite);
  assert.ok(configWrite < configReplace);
  assert.ok(configReplace < configAcl);
  assert.ok(configAcl < startup);
  assert.ok(startup < launch);
  assert.match(INSTALL, /ConvertTo-Json -Depth 8 \| Set-Content -LiteralPath \$ConfigTempPath/);
  assert.match(INSTALL, /\[System\.IO\.File\]::Replace\(\$ConfigTempPath, \$ConfigPath, \$null\)/);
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
  assert.match(section, /MessageBox MB_OK\|MB_ICONSTOP/);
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
  const remoteCall = indexOfOrFail(STOP, "Invoke-RestMethod");
  assert.ok(localFlag < processQuery);
  assert.ok(processQuery < kill);
  assert.ok(kill < remoteCall);
  assert.match(STOP, /IndexOf\(\$AgentScript, \[StringComparison\]::OrdinalIgnoreCase\)/);
  assert.match(STOP, /\/T \/F/);
  assert.match(STOP, /if \(\$ReturnToCaller\) \{ throw \}/);
  assert.match(STOP, /exit 1/);
  assert.match(STOP, /if \(-not \$ReturnToCaller\) \{ exit 0 \}/);
});

test("generated serverless agent text exactly matches the Windows source files", () => {
  for (const [name, source] of Object.entries(AGENT_FILE_TEXT)) {
    assert.equal(source, read(`agent/windows/${name}`), name);
  }
});
