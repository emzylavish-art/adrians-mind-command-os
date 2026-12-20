<#
.SYNOPSIS
  Disposable Windows lifecycle tests for the signed Companion installer.
.DESCRIPTION
  Uses a loopback-only fixture dashboard that accepts one fixed test pairing
  code. The worker launch is stubbed, profile data is isolated, and the current
  user's Run entry is restored in finally. Never points at production.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)] [string]$RepositoryRoot,
  [Parameter(Mandatory = $true)] [string]$CompiledInstallerPath,
  [string]$NodePath = "node"
)

$ErrorActionPreference = "Stop"
$RepositoryRoot = (Resolve-Path -LiteralPath $RepositoryRoot).Path
$CompiledInstallerPath = (Resolve-Path -LiteralPath $CompiledInstallerPath).Path
$InstallerScript = Join-Path $RepositoryRoot "agent\windows\Install-MindAgent.ps1"
$PairNowScript = Join-Path $RepositoryRoot "agent\windows\Pair-Now.ps1"
$EmergencyStopScript = Join-Path $RepositoryRoot "agent\windows\Emergency-Stop.ps1"
$FixtureScript = Join-Path $RepositoryRoot "scripts\agent\windows-installer-fixture-server.mjs"
$StartupName = "MindCommandLocalAgent"
$RunKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$FixturePairingCode = "TEST-2345"
$FixtureBuildToken = "TEST-ONLY-BUILD-TOKEN"
if (Test-Path -LiteralPath $NodePath -PathType Leaf) {
  $NodeExe = (Resolve-Path -LiteralPath $NodePath).Path
} else {
  $NodeCommand = Get-Command -Name $NodePath -ErrorAction Stop
  $NodeExe = $NodeCommand.Source
}
if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe -PathType Leaf)) { throw "NodePath must resolve to a native executable." }
foreach ($path in @($InstallerScript, $PairNowScript, $EmergencyStopScript, $FixtureScript, $CompiledInstallerPath)) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Required smoke-test file is missing: $path" }
}

$TestRoot = Join-Path $env:TEMP ("mind-installer-smoke-" + [Guid]::NewGuid().ToString("N"))
$PreviousLocalAppData = $env:LOCALAPPDATA
$PreviousUserProfile = $env:USERPROFILE
$PreviousStartupExists = $false
$PreviousStartupValue = $null
if (Test-Path -LiteralPath $RunKey) {
  $previousRunEntry = Get-ItemProperty -LiteralPath $RunKey -ErrorAction Stop
  $previousStartupProperty = $previousRunEntry.PSObject.Properties[$StartupName]
  if ($null -ne $previousStartupProperty) {
    $PreviousStartupExists = $true
    $PreviousStartupValue = [string]$previousStartupProperty.Value
  }
}
$FixtureProcess = $null
$FixtureBaseUrl = $null
$StopTestWorkerProcess = $null
$MocksInstalled = $false

function Assert-True([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw "Windows installer smoke assertion failed: $Message" }
}

function Reset-StartupEntry {
  if (Test-Path -LiteralPath $RunKey) {
    Remove-ItemProperty -LiteralPath $RunKey -Name $StartupName -ErrorAction SilentlyContinue
  }
}

function Set-TestProfile([string]$Name) {
  $profileRoot = Join-Path $TestRoot $Name
  $env:LOCALAPPDATA = Join-Path $profileRoot "LocalAppData"
  $env:USERPROFILE = Join-Path $profileRoot "UserProfile"
  New-Item -ItemType Directory -Force -Path $env:LOCALAPPDATA, $env:USERPROFILE | Out-Null
}

function Reset-Fixture([string]$Mode) {
  $body = @{ mode = $Mode } | ConvertTo-Json
  $null = Invoke-RestMethod -Method Post -Uri ($FixtureBaseUrl + "/__test/config") -Body $body -ContentType "application/json" -TimeoutSec 5 -ErrorAction Stop
}

function Get-FixtureState {
  return Invoke-RestMethod -Method Get -Uri ($FixtureBaseUrl + "/__test/state") -TimeoutSec 5 -ErrorAction Stop
}

function New-InstallerArguments([bool]$EnableBuildJobs) {
  $arguments = @{
    DashboardUrl = $FixtureBaseUrl
    PairingCode = $FixturePairingCode
    NodePath = $NodeExe
    KimiPath = "fixture-kimi-not-installed"
  }
  if ($EnableBuildJobs) { $arguments.EnableBuildJobs = $true }
  return $arguments
}

function Invoke-WaitedProcess {
  param(
    [Parameter(Mandatory = $true)] [string]$FilePath,
    [Parameter(Mandatory = $true)] [string[]]$ArgumentList,
    [Parameter(Mandatory = $true)] [string]$Operation,
    [ValidateRange(1, 600)] [int]$TimeoutSeconds = 120
  )
  Write-Host "[smoke] Starting $Operation."
  $process = Start-Process -FilePath $FilePath -ArgumentList $ArgumentList -PassThru
  if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
    $processId = $process.Id
    try { & taskkill.exe /PID $processId /T /F | Out-Null } catch { }
    try { if (-not $process.HasExited) { $process.Kill() } } catch { }
    throw "$Operation did not exit within $TimeoutSeconds seconds (PID $processId)."
  }
  $process.Refresh()
  $exitCode = [int]$process.ExitCode
  Write-Host "[smoke] $Operation exited with code $exitCode."
  return $exitCode
}

function Invoke-StagedUninstall {
  param(
    [Parameter(Mandatory = $true)] [string]$InstallDirectory,
    [Parameter(Mandatory = $true)] [string]$Operation
  )
  $sourceUninstaller = Join-Path $InstallDirectory "Uninstall.exe"
  if (-not (Test-Path -LiteralPath $sourceUninstaller -PathType Leaf)) { throw "The installed uninstaller is missing: $sourceUninstaller" }
  $stagingDirectory = Join-Path $TestRoot ("uninstaller-run-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Force -Path $stagingDirectory | Out-Null
  $stagedUninstaller = Join-Path $stagingDirectory "Uninstall.exe"
  Copy-Item -LiteralPath $sourceUninstaller -Destination $stagedUninstaller -Force
  try {
    # NSIS uninstallers normally self-copy and return before the copied process
    # exits. Run a staged copy with _?= so this process owns the real exit code.
    return Invoke-WaitedProcess -FilePath $stagedUninstaller -ArgumentList @("/S", "_?=$InstallDirectory") -Operation $Operation
  } finally {
    if (Test-Path -LiteralPath $stagingDirectory) {
      Remove-Item -LiteralPath $stagingDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

function Invoke-ExpectedInstallFailure([hashtable]$Parameters) {
  $failed = $false
  try {
    & $InstallerScript @Parameters
  } catch {
    $failed = $true
  }
  Assert-True $failed "the injected post-handshake failure should escape the installer"
}

function Start-FixtureServer {
  $readyFile = Join-Path $TestRoot "fixture-ready.json"
  $processInfo = New-Object System.Diagnostics.ProcessStartInfo
  $processInfo.FileName = $NodeExe
  $processInfo.Arguments = '"' + $FixtureScript + '"'
  $processInfo.UseShellExecute = $false
  $processInfo.EnvironmentVariables["MIND_FIXTURE_REPO_ROOT"] = $RepositoryRoot
  $processInfo.EnvironmentVariables["MIND_FIXTURE_READY_FILE"] = $readyFile
  $script:FixtureProcess = [System.Diagnostics.Process]::Start($processInfo)
  if ($null -eq $script:FixtureProcess) { throw "Could not start the local fixture dashboard." }
  $deadline = [DateTime]::UtcNow.AddSeconds(20)
  while (-not (Test-Path -LiteralPath $readyFile) -and [DateTime]::UtcNow -lt $deadline) {
    if ($script:FixtureProcess.HasExited) { throw "Fixture dashboard exited before becoming ready." }
    Start-Sleep -Milliseconds 100
  }
  if (-not (Test-Path -LiteralPath $readyFile)) { throw "Fixture dashboard did not become ready within 20 seconds." }
  $ready = Get-Content -Raw -LiteralPath $readyFile | ConvertFrom-Json
  $script:FixtureBaseUrl = "http://127.0.0.1:$($ready.port)"
  $null = Invoke-RestMethod -Method Get -Uri ($script:FixtureBaseUrl + "/__test/state") -TimeoutSec 5 -ErrorAction Stop
}

function Install-TestMocks {
  $global:InstallerLaunchMode = "succeed"
  $global:InstallerStopFailure = $false
  $global:FixtureBuildToken = $FixtureBuildToken
  function global:Start-Process {
    [CmdletBinding()]
    param([string]$FilePath, [string[]]$ArgumentList)
    if ($global:InstallerLaunchMode -eq "throw") { throw "Injected fixture Start-Process failure." }
    # Do not start a real worker in these disposable pairing tests.
  }
  function global:Read-Host {
    [CmdletBinding()]
    param([string]$Prompt, [switch]$AsSecureString)
    if ($AsSecureString) { return ConvertTo-SecureString -String $global:FixtureBuildToken -AsPlainText -Force }
    return $global:FixtureBuildToken
  }
  function global:Get-CimInstance {
    [CmdletBinding()]
    param([string]$ClassName, [string]$Filter, [int]$OperationTimeoutSec)
    if ($global:InstallerStopFailure) { throw "Injected fixture local-stop failure." }
    return @()
  }
  $script:MocksInstalled = $true
  Assert-True ((Get-Command Start-Process).CommandType -eq "Function") "worker launch must be intercepted by the fixture function"
}

function Remove-TestMocks {
  if ($script:MocksInstalled) {
    Remove-Item Function:\global:Start-Process -ErrorAction SilentlyContinue
    Remove-Item Function:\global:Read-Host -ErrorAction SilentlyContinue
    Remove-Item Function:\global:Get-CimInstance -ErrorAction SilentlyContinue
    Remove-Variable InstallerLaunchMode, InstallerStopFailure, FixtureBuildToken -Scope Global -ErrorAction SilentlyContinue
    $script:MocksInstalled = $false
  }
}

try {
  New-Item -ItemType Directory -Force -Path $TestRoot | Out-Null
  if (-not (Test-Path -LiteralPath $RunKey)) { New-Item -Path $RunKey -Force | Out-Null }
  Reset-StartupEntry
  Set-TestProfile "nsis"
  Start-FixtureServer

  # Reject malformed codes in the actual Pair-Now wrapper before any HTTP call.
  $pairNowRejected = $false
  try {
    & $PairNowScript -DashboardUrl $FixtureBaseUrl -PairingCode "not-a-pairing-code"
  } catch {
    $pairNowRejected = $true
  }
  Assert-True $pairNowRejected "Pair-Now accepted a pairing code outside its documented format"
  $pairNowState = Get-FixtureState
  Assert-True ($pairNowState.handshakeAttemptCount -eq 0) "Pair-Now sent a malformed pairing code to the fixture"

  # Compile artifact is exercised through silent install/uninstall; the build is
  # produced by makensis in the workflow before this script is called.
  $nsisInstallPath = Join-Path $TestRoot "nsis-install"
  Assert-True (-not $nsisInstallPath.Contains(" ")) "NSIS /D test path must not contain spaces"
  $installExitCode = Invoke-WaitedProcess -FilePath $CompiledInstallerPath -ArgumentList @("/S", "/D=$nsisInstallPath") -Operation "NSIS silent install"
  Assert-True ($installExitCode -eq 0) "NSIS silent install exited with $installExitCode"
  foreach ($name in @("Install-MindAgent.ps1", "Uninstall-MindAgent.ps1", "Emergency-Stop.ps1", "MindAgent.ps1", "Pair-Now.ps1", "Uninstall.exe")) {
    Assert-True (Test-Path -LiteralPath (Join-Path $nsisInstallPath $name) -PathType Leaf) "NSIS did not install $name"
  }

  # Exercise the bundled stop helper through NSIS cleanup with no paired config
  # or worker. The runner is disposable and the helper has no remote endpoint.
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  New-Item -ItemType Directory -Force -Path $agentRoot | Out-Null
  Copy-Item -LiteralPath $EmergencyStopScript -Destination (Join-Path $agentRoot "Emergency-Stop.ps1") -Force
  $uninstallHelper = Join-Path $nsisInstallPath "Uninstall-MindAgent.ps1"
  $realHelperText = Get-Content -Raw -LiteralPath $uninstallHelper
  [System.IO.File]::WriteAllText($uninstallHelper, "exit 1`r`n", [System.Text.Encoding]::UTF8)
  $failedUninstallExit = Invoke-StagedUninstall -InstallDirectory $nsisInstallPath -Operation "NSIS cleanup-failure uninstall"
  Assert-True ($failedUninstallExit -ne 0) "NSIS did not propagate the injected cleanup failure"
  Assert-True (Test-Path -LiteralPath (Join-Path $nsisInstallPath "Install-MindAgent.ps1") -PathType Leaf) "NSIS deleted files after cleanup failure"
  [System.IO.File]::WriteAllText($uninstallHelper, $realHelperText, [System.Text.Encoding]::UTF8)
  $uninstallExitCode = Invoke-StagedUninstall -InstallDirectory $nsisInstallPath -Operation "NSIS successful uninstall"
  Assert-True ($uninstallExitCode -eq 0) "NSIS silent uninstall exited with $uninstallExitCode"
  Assert-True (-not (Test-Path -LiteralPath $nsisInstallPath)) "NSIS left its install directory after successful uninstall"
  Assert-True (-not (Test-Path -LiteralPath $agentRoot)) "NSIS uninstall left the per-user agent root"

  # Exercise the actual process-discovery and tree-kill path with a disposable
  # same-user PowerShell fixture worker; it has no config or network behavior.
  Set-TestProfile "stop"
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  New-Item -ItemType Directory -Force -Path $agentRoot | Out-Null
  $testWorkerScript = Join-Path $agentRoot "MindAgent.ps1"
  $workerReadyFile = Join-Path $TestRoot "stop-worker-ready.txt"
  $workerReadyLiteral = $workerReadyFile.Replace("'", "''")
  $workerText = "Set-Content -LiteralPath '$workerReadyLiteral' -Value 'ready'`r`nwhile (`$true) { Start-Sleep -Seconds 1 }`r`n"
  [System.IO.File]::WriteAllText($testWorkerScript, $workerText, [System.Text.Encoding]::ASCII)
  $WorkerPowerShell = Join-Path $PSHOME "powershell.exe"
  $StopTestWorkerProcess = Start-Process -FilePath $WorkerPowerShell -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ('"' + $testWorkerScript + '"')) -PassThru -WindowStyle Hidden
  $workerReadyDeadline = [DateTime]::UtcNow.AddSeconds(10)
  while (-not (Test-Path -LiteralPath $workerReadyFile -PathType Leaf) -and [DateTime]::UtcNow -lt $workerReadyDeadline) {
    $StopTestWorkerProcess.Refresh()
    if ($StopTestWorkerProcess.HasExited) { throw "Disposable stop-test worker exited before readiness." }
    Start-Sleep -Milliseconds 100
  }
  Assert-True (Test-Path -LiteralPath $workerReadyFile -PathType Leaf) "disposable stop-test worker did not become ready"
  & $EmergencyStopScript -ReturnToCaller -LocalOnly
  $stopFlag = Join-Path $agentRoot "EMERGENCY_STOP"
  Assert-True (Test-Path -LiteralPath $stopFlag -PathType Leaf) "emergency stop did not create its local marker"
  $workerExited = $StopTestWorkerProcess.WaitForExit(10000)
  Assert-True $workerExited "emergency stop did not terminate the disposable matching PowerShell worker"
  $StopTestWorkerProcess = $null

  Install-TestMocks
  $global:InstallerLaunchMode = "succeed"
  Reset-Fixture "success"
  Set-TestProfile "re-pair-success"
  Reset-StartupEntry
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  New-Item -ItemType Directory -Force -Path $agentRoot | Out-Null
  [System.IO.File]::WriteAllText((Join-Path $agentRoot "config.json"), (@{ tokenId = "old-token-id"; token = "old-token" } | ConvertTo-Json), [System.Text.Encoding]::UTF8)
  Set-Content -LiteralPath (Join-Path $agentRoot "EMERGENCY_STOP") -Value "old stop marker" -Encoding ascii
  $global:InstallerLaunchMode = "succeed"
  $installParameters = New-InstallerArguments $false
  & $InstallerScript @installParameters
  $successState = Get-FixtureState
  $newConfig = Get-Content -Raw -LiteralPath (Join-Path $agentRoot "config.json") | ConvertFrom-Json
  Assert-True ($successState.handshakeCount -eq 1) "successful re-pair did not complete one fixture handshake"
  Assert-True ($successState.events.IndexOf("manifest-verify") -lt $successState.events.IndexOf("handshake")) "signed manifest verification did not precede the fixture handshake"
  Assert-True ($newConfig.tokenId -ne "old-token-id") "successful re-pair did not replace the old config"
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $agentRoot "EMERGENCY_STOP"))) "successful re-pair did not clear the old local marker after config persistence"
  $successfulStartup = (Get-ItemProperty -LiteralPath $RunKey -ErrorAction Stop).PSObject.Properties[$StartupName]
  Assert-True ($null -ne $successfulStartup) "successful re-pair did not create the Startup entry"

  # First-install rollback after config commit: local stop, device revoke, Build
  # revoke, removal of the new config/Startup entry, and a retained stop marker.
  Reset-Fixture "success"
  Set-TestProfile "first-install-failure"
  Reset-StartupEntry
  $global:InstallerLaunchMode = "throw"
  $global:InstallerStopFailure = $false
  $global:FixtureBuildToken = "TEST-ONLY-BUILD-TOKEN"
  $installParameters = New-InstallerArguments $true
  Invoke-ExpectedInstallFailure $installParameters
  $firstFailureState = Get-FixtureState
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  Assert-True ($firstFailureState.handshakeCount -eq 1) "first-install failure did not reach the fixture handshake"
  Assert-True ($firstFailureState.deviceRevocationCount -eq 1) "first-install rollback did not attempt device revocation"
  Assert-True ($firstFailureState.buildRevocationCount -eq 1 -and $firstFailureState.buildAuthorizationHeaderSeen) "first-install rollback did not revoke the supplied test Build token"
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $agentRoot "config.json"))) "first-install rollback left its new config"
  Assert-True (Test-Path -LiteralPath (Join-Path $agentRoot "EMERGENCY_STOP") -PathType Leaf) "first-install rollback did not retain its local stop marker"
  Assert-True (-not (Test-Path -LiteralPath $RunKey) -or $null -eq (Get-ItemProperty -LiteralPath $RunKey).PSObject.Properties[$StartupName]) "first-install rollback left the new Startup entry"

  # Re-install rollback preserves previous config/Startup and does not revoke a
  # Build token that remains part of the previous installation.
  Reset-Fixture "success"
  Set-TestProfile "reinstall-same-build-failure"
  Reset-StartupEntry
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  New-Item -ItemType Directory -Force -Path $agentRoot | Out-Null
  $oldConfig = @{ dashboardUrl = $FixtureBaseUrl; tokenId = "old-token-id"; token = "old-device-token"; jobToken = $FixtureBuildToken } | ConvertTo-Json -Depth 5
  [System.IO.File]::WriteAllText((Join-Path $agentRoot "config.json"), $oldConfig, [System.Text.Encoding]::UTF8)
  Set-Content -LiteralPath (Join-Path $agentRoot "EMERGENCY_STOP") -Value "old stop marker" -Encoding ascii
  $previousStartupValue = "old-startup-command-from-fixture"
  Set-ItemProperty -LiteralPath $RunKey -Name $StartupName -Value $previousStartupValue
  $global:InstallerLaunchMode = "throw"
  $installParameters = New-InstallerArguments $true
  Invoke-ExpectedInstallFailure $installParameters
  $sameBuildState = Get-FixtureState
  $restoredConfig = Get-Content -Raw -LiteralPath (Join-Path $agentRoot "config.json") | ConvertFrom-Json
  $restoredStartupProperty = (Get-ItemProperty -LiteralPath $RunKey).PSObject.Properties[$StartupName]
  Assert-True ($sameBuildState.deviceRevocationCount -eq 1) "re-install rollback did not revoke its new device token"
  Assert-True ($sameBuildState.buildRevocationCount -eq 0) "re-install rollback revoked the Build token retained by the old config"
  Assert-True ($restoredConfig.tokenId -eq "old-token-id" -and $restoredConfig.jobToken -eq $FixtureBuildToken) "re-install rollback did not restore the old config"
  Assert-True ($null -ne $restoredStartupProperty -and [string]$restoredStartupProperty.Value -eq $previousStartupValue) "re-install rollback did not restore the old Startup value"
  Assert-True (Test-Path -LiteralPath (Join-Path $agentRoot "EMERGENCY_STOP") -PathType Leaf) "re-install rollback did not leave the local stop marker set"

  # Independent remote failures must not block local restoration.
  Reset-Fixture "both-revokes-fail"
  Set-TestProfile "reinstall-remote-failures"
  Reset-StartupEntry
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  New-Item -ItemType Directory -Force -Path $agentRoot | Out-Null
  $oldConfig = @{ dashboardUrl = $FixtureBaseUrl; tokenId = "old-token-id-2"; token = "old-device-token-2"; jobToken = "OLD-ONLY-BUILD-TOKEN" } | ConvertTo-Json -Depth 5
  [System.IO.File]::WriteAllText((Join-Path $agentRoot "config.json"), $oldConfig, [System.Text.Encoding]::UTF8)
  Set-ItemProperty -LiteralPath $RunKey -Name $StartupName -Value "another-old-startup-command"
  $global:InstallerLaunchMode = "throw"
  $global:FixtureBuildToken = "TEST-ONLY-BUILD-TOKEN"
  $installParameters = New-InstallerArguments $true
  Invoke-ExpectedInstallFailure $installParameters
  $remoteFailureState = Get-FixtureState
  $restoredRemoteFailureConfig = Get-Content -Raw -LiteralPath (Join-Path $agentRoot "config.json") | ConvertFrom-Json
  Assert-True ($remoteFailureState.deviceRevocationCount -eq 1 -and $remoteFailureState.buildRevocationCount -eq 1) "rollback did not attempt both independent remote revocations"
  Assert-True ($restoredRemoteFailureConfig.tokenId -eq "old-token-id-2") "remote revoke failure prevented previous config restoration"
  Assert-True (Test-Path -LiteralPath (Join-Path $agentRoot "EMERGENCY_STOP") -PathType Leaf) "remote revoke failure cleared the local stop marker"

  # If local termination cannot be confirmed, keep the persisted config and
  # startup state for manual cleanup even though remote revocation is attempted.
  Reset-Fixture "success"
  Set-TestProfile "local-stop-failure"
  Reset-StartupEntry
  $global:InstallerLaunchMode = "throw"
  $global:InstallerStopFailure = $true
  $installParameters = New-InstallerArguments $false
  Invoke-ExpectedInstallFailure $installParameters
  $localStopFailureState = Get-FixtureState
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  $retainedConfig = Get-Content -Raw -LiteralPath (Join-Path $agentRoot "config.json") | ConvertFrom-Json
  Assert-True ($localStopFailureState.deviceRevocationCount -eq 1) "local-stop failure did not still attempt remote device revocation"
  Assert-True ($retainedConfig.tokenId -like "fixture-token-id-*") "local-stop failure did not retain the installed config for manual cleanup"
  Assert-True (Test-Path -LiteralPath (Join-Path $agentRoot "EMERGENCY_STOP") -PathType Leaf) "local-stop failure did not leave the flag written before process inspection"

  # An invalid signed manifest must stop before key generation, pairing, or config.
  Reset-Fixture "manifest-signature-invalid"
  Set-TestProfile "invalid-manifest"
  $verifyParameters = @{ DashboardUrl = $FixtureBaseUrl; VerifyOnly = $true }
  Invoke-ExpectedInstallFailure $verifyParameters
  $invalidManifestState = Get-FixtureState
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  Assert-True ($invalidManifestState.manifestGetCount -eq 1 -and $invalidManifestState.manifestVerifyCount -eq 0) "invalid manifest did not fail at signature verification"
  Assert-True ($invalidManifestState.handshakeAttemptCount -eq 0) "invalid manifest reached the pairing endpoint"
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $agentRoot "keys"))) "invalid manifest generated device keys"

  # A rejected handshake must not be mistaken for an accepted pair or trigger
  # remote rollback against a response that never issued credentials.
  Reset-Fixture "handshake-rejected"
  Set-TestProfile "rejected-handshake"
  $installParameters = New-InstallerArguments $false
  Invoke-ExpectedInstallFailure $installParameters
  $rejectedHandshakeState = Get-FixtureState
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  Assert-True ($rejectedHandshakeState.handshakeAttemptCount -eq 1 -and $rejectedHandshakeState.handshakeRejectCount -eq 1) "rejected handshake was not observed by the fixture"
  Assert-True ($rejectedHandshakeState.handshakeCount -eq 0 -and $rejectedHandshakeState.deviceRevocationCount -eq 0) "rejected handshake was incorrectly treated as accepted"
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $agentRoot "config.json"))) "rejected handshake wrote a config"

  # A transport failure after the fake dashboard accepted a code is an explicit
  # best-effort limitation: no token reached the client, so it cannot revoke it.
  Reset-Fixture "handshake-response-lost"
  Set-TestProfile "lost-handshake-response"
  $installParameters = New-InstallerArguments $false
  Invoke-ExpectedInstallFailure $installParameters
  $lostResponseState = Get-FixtureState
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  Assert-True ($lostResponseState.handshakeAttemptCount -eq 1 -and $lostResponseState.handshakeCount -eq 1) "lost-response fixture did not record server-side acceptance"
  Assert-True ($lostResponseState.deviceRevocationCount -eq 0) "installer issued a revoke without receiving a device token"
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $agentRoot "config.json"))) "lost handshake response wrote a config"

  # An incomplete successful-handshake response must fail before config/startup
  # persistence and must not make a malformed revocation request.
  Reset-Fixture "missing-handshake-token"
  Set-TestProfile "incomplete-handshake"
  Reset-StartupEntry
  $global:InstallerStopFailure = $false
  $installParameters = New-InstallerArguments $false
  Invoke-ExpectedInstallFailure $installParameters
  $incompleteState = Get-FixtureState
  $agentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
  Assert-True ($incompleteState.handshakeAttemptCount -eq 1 -and $incompleteState.handshakeCount -eq 1 -and $incompleteState.deviceRevocationCount -eq 0) "incomplete response should fail safely without malformed revoke"
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $agentRoot "config.json"))) "incomplete handshake wrote a config"

  Write-Host "Windows installer smoke tests passed: NSIS install/uninstall, local stop, Pair-Now format rejection, successful re-pair, first-install rollback, prior-state restoration, independent remote-revoke failures, local-stop failure, invalid manifest, rejected/lost/incomplete handshake responses."
} finally {
  Remove-TestMocks
  if ($null -ne $StopTestWorkerProcess) {
    try {
      if (-not $StopTestWorkerProcess.HasExited) {
        & taskkill.exe /PID $StopTestWorkerProcess.Id /T /F | Out-Null
        $StopTestWorkerProcess.WaitForExit(5000) | Out-Null
      }
    } catch { }
  }
  if ($null -ne $FixtureProcess) {
    try { if (-not $FixtureProcess.HasExited) { $FixtureProcess.Kill(); $FixtureProcess.WaitForExit(5000) | Out-Null } } catch { }
  }
  Reset-StartupEntry
  if ($PreviousStartupExists) {
    Set-ItemProperty -LiteralPath $RunKey -Name $StartupName -Value $PreviousStartupValue -ErrorAction SilentlyContinue
  }
  $env:LOCALAPPDATA = $PreviousLocalAppData
  $env:USERPROFILE = $PreviousUserProfile
  if (Test-Path -LiteralPath $TestRoot) { Remove-Item -LiteralPath $TestRoot -Recurse -Force -ErrorAction SilentlyContinue }
}
