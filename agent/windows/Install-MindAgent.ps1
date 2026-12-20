<#
.SYNOPSIS
  Installs the Mind Command local companion agent for the current Windows user (HP EliteBook).

.DESCRIPTION
  - Per-user only. Does NOT request admin elevation unless you pass -ForceAdmin (not required).
  - Does NOT disable Windows Defender, firewall, UAC, or any security setting.
  - Writes config + keypair under %LOCALAPPDATA%\MindCommandAgent\
  - Private key never leaves this machine.
  - Registers a clearly named current-user Startup entry (MindCommandLocalAgent) that uninstall removes.
  - Idempotent: re-running refreshes files and startup without duplicating entries.

.PARAMETER DashboardUrl
  Base URL of the Mind Command dashboard (e.g. https://mind.example.com).

.PARAMETER PairingCode
  One-time pairing code minted in the dashboard (expires quickly).

.PARAMETER DeviceName
  Friendly device name shown on the Build card.
#>
[CmdletBinding()]
param(
  [string]$DashboardUrl = "",
  [string]$PairingCode = "",
  [string]$DeviceName = $env:COMPUTERNAME,
  [string]$KimiPath = "kimi",
  [string]$NodePath = "node",
  [switch]$EnableBuildJobs,
  [switch]$ForceAdmin,
  [switch]$VerifyOnly
)

$ErrorActionPreference = "Stop"
if ($VerifyOnly -and -not $DashboardUrl) {
  $verifyRequestPath = Join-Path $PSScriptRoot "pair-request.txt"
  if (-not (Test-Path -LiteralPath $verifyRequestPath -PathType Leaf)) { throw "No dashboard URL was provided for manifest verification." }
  try {
    $DashboardUrl = [string](Get-Content -LiteralPath $verifyRequestPath -TotalCount 1 -ErrorAction Stop)
  } finally {
    Remove-Item -LiteralPath $verifyRequestPath -Force -ErrorAction SilentlyContinue
  }
}

# Transport: HTTPS only (localhost HTTP allowed for dev)
try {
  $dashUri = [Uri]$DashboardUrl
} catch { throw "DashboardUrl is not a valid URL." }
$isLocal = $dashUri.Host -in @("localhost", "127.0.0.1", "[::1]")
if (-not $dashUri.IsAbsoluteUri -or $dashUri.UserInfo -or $dashUri.AbsolutePath -ne "/" -or $dashUri.Query -or $dashUri.Fragment -or
    ($dashUri.Scheme -ne "https" -and -not ($dashUri.Scheme -eq "http" -and $isLocal))) {
  throw "DashboardUrl must be an HTTPS origin. HTTP is only allowed for localhost."
}
$dashboardOrigin = $dashUri.GetLeftPart([UriPartial]::Authority)

$AgentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
$KeyDir = Join-Path $AgentRoot "keys"
$ConfigPath = Join-Path $AgentRoot "config.json"
$ConfigTempPath = $ConfigPath + ".new"
$FlagPath = Join-Path $AgentRoot "EMERGENCY_STOP"
$LogPath = Join-Path $AgentRoot "agent.log"
$AgentScript = Join-Path $AgentRoot "MindAgent.ps1"
$StopScript = Join-Path $AgentRoot "Emergency-Stop.ps1"
$KimiClientScript = Join-Path $AgentRoot "KimiAcpClient.mjs"
$StartupName = "MindCommandLocalAgent"

if ($ForceAdmin) {
  Write-Warning "Admin is not required for this install. Continuing as current user only."
}

# Verify the signed bundle before generating device keys, sending the pairing
# code, persisting credentials, or registering startup.
function Get-Sha256([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Missing agent file: $(Split-Path -Leaf $Path)" }
  $hash = Get-FileHash -Algorithm SHA256 -LiteralPath $Path
  return $hash.Hash.ToLowerInvariant()
}
$manifestUri = $dashboardOrigin + "/api/mind/pairing/manifest"
try {
  $remote = Invoke-RestMethod -Method Get -Uri $manifestUri -MaximumRedirection 0 -TimeoutSec 10
} catch {
  throw "Could not fetch signed agent manifest from dashboard. $($_.Exception.Message)"
}
if (-not $remote.ok -or -not $remote.manifest) { throw "Dashboard did not return a signed agent manifest." }
$manifestNames = @("MindAgent.ps1", "Emergency-Stop.ps1", "KimiAcpClient.mjs", "Install-MindAgent.ps1", "Uninstall-MindAgent.ps1")
$localHashes = @{}
foreach ($name in $manifestNames) {
  $localHashes[$name] = Get-Sha256 (Join-Path $PSScriptRoot $name)
  $expected = $remote.manifest.files.$name
  if (-not $expected -or $localHashes[$name] -ne $expected.ToLowerInvariant()) {
    throw "Agent file hash mismatch for $name -- refusing to install (tamper/hijack)."
  }
}
$verifyUri = $dashboardOrigin + "/api/mind/pairing/manifest?op=verify"
$verifyBody = @{ manifest = $remote.manifest; localFiles = $localHashes } | ConvertTo-Json -Depth 6
$verified = Invoke-RestMethod -Method Post -Uri $verifyUri -Body $verifyBody -ContentType "application/json" -MaximumRedirection 0 -TimeoutSec 10
if (-not $verified.ok) { throw "Manifest signature verification failed: $($verified.error)" }
if ($VerifyOnly) {
  Write-Host "Signed agent bundle verified. No key, pairing, config, or startup state was created."
  exit 0
}
if (-not $PairingCode) { throw "PairingCode is required unless using -VerifyOnly." }

if (-not (Get-Command $NodePath -ErrorAction SilentlyContinue)) { throw "Node.js executable was not found at the configured NodePath." }

# Ask for the optional owner-issued Build token before pairing so canceling an
# interactive prompt cannot leave a newly paired server device without config.
$jobToken = $null
if ($EnableBuildJobs) {
  $secureToken = Read-Host "Enter the separate Build agent token issued for this PC" -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
  try {
    $jobToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if (-not $jobToken.Trim()) { throw "A separate Build agent token is required." }
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  }
}
$rollbackJobToken = $jobToken
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
function Set-UserOnlyAcl([string]$Path, [string]$Rights) {
  & icacls $Path /reset | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not reset ACL for $(Split-Path -Leaf $Path)." }
  & icacls $Path /inheritance:r /grant:r "$($currentUser):$Rights" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not restrict ACL for $(Split-Path -Leaf $Path) to the current user." }
}

New-Item -ItemType Directory -Force -Path $AgentRoot | Out-Null
Set-UserOnlyAcl $AgentRoot "(OI)(CI)F"
New-Item -ItemType Directory -Force -Path $KeyDir | Out-Null
Set-UserOnlyAcl $KeyDir "(OI)(CI)F"
if (Test-Path -LiteralPath $ConfigPath) {
  if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "The config path is not a file." }
  Set-UserOnlyAcl $ConfigPath "M"
}
if (Test-Path -LiteralPath $ConfigTempPath) {
  if (-not (Test-Path -LiteralPath $ConfigTempPath -PathType Leaf)) { throw "The temporary config path is not a file." }
  Set-UserOnlyAcl $ConfigTempPath "M"
  Remove-Item -LiteralPath $ConfigTempPath -Force -ErrorAction Stop
}

# Generate RSA keypair locally if missing (private key stays on disk, never uploaded).
$PrivPath = Join-Path $KeyDir "device_private.pem"
$PubPath = Join-Path $KeyDir "device_public.pem"
foreach ($keyPath in @($PrivPath, $PubPath)) {
  if (Test-Path -LiteralPath $keyPath -PathType Leaf) { Set-UserOnlyAcl $keyPath "M" }
}
if (-not (Test-Path $PrivPath) -or -not (Test-Path $PubPath)) {
  # The Windows PowerShell 5.1 runtime does not expose the PEM export methods.
  # Use the same Node executable as the Companion and never print key material.
  $keyScript = @'
const fs = require("node:fs");
const crypto = require("node:crypto");
const [privatePath, publicPath] = process.argv.slice(2);
if (!fs.existsSync(privatePath)) {
  if (fs.existsSync(publicPath)) throw Error("Public key exists without its corresponding private key.");
  const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  fs.writeFileSync(privatePath, pair.privateKey.export({type:"pkcs8",format:"pem"}), {flag:"wx", mode:0o600});
}
if (!fs.existsSync(publicPath)) {
  const pub = crypto.createPublicKey(fs.readFileSync(privatePath)).export({type:"spki",format:"pem"});
  fs.writeFileSync(publicPath, pub, {flag:"wx"});
}
'@
  $keyScript | & $NodePath - $PrivPath $PubPath
  if ($LASTEXITCODE -ne 0) { throw "Device key generation failed." }
}
Set-UserOnlyAcl $PrivPath "M"
Set-UserOnlyAcl $PubPath "M"

$PublicKeyPem = Get-Content -Raw -Path $PubPath

# Prepare and verify the local worker before creating a server-side pairing.
New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE "MindWorkspace") | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot "MindAgent.ps1") $AgentScript
Copy-Item -Force (Join-Path $PSScriptRoot "Emergency-Stop.ps1") $StopScript
Copy-Item -Force (Join-Path $PSScriptRoot "KimiAcpClient.mjs") $KimiClientScript
foreach ($name in @("MindAgent.ps1", "Emergency-Stop.ps1", "KimiAcpClient.mjs")) {
  $installedPath = Join-Path $AgentRoot $name
  Set-UserOnlyAcl $installedPath "M"
  if ((Get-Sha256 $installedPath) -ne $localHashes[$name]) {
    throw "Installed agent file hash mismatch for $name -- refusing to pair."
  }
}
$AgentManifestPath = Join-Path $AgentRoot "agent.manifest.json"
$remote.manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $AgentManifestPath -Encoding utf8
Set-UserOnlyAcl $AgentManifestPath "M"

# Snapshot replaceable local state before creating a server-side pairing. Keep
# credential data in memory only; never create an on-disk rollback copy.
$originalConfigExists = $false
$originalConfigContent = $null
$originalConfigJobToken = $null
$originalStartupExists = $false
$originalStartupValue = $null
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$psFull = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
$cmd = "`"$psFull`" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$AgentScript`""
if (Test-Path -LiteralPath $ConfigPath) {
  if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "The config path is not a file." }
  $originalConfigExists = $true
  $originalConfigContent = Get-Content -Raw -LiteralPath $ConfigPath -ErrorAction Stop
  try {
    $originalConfigObject = $originalConfigContent | ConvertFrom-Json -ErrorAction Stop
    if ($originalConfigObject.jobToken) { $originalConfigJobToken = [string]$originalConfigObject.jobToken }
  } catch {
    # Preserve malformed legacy config exactly; only a parsed token can be exempted from revocation.
  }
}
if (Test-Path -LiteralPath $runKey) {
  $originalRunEntry = Get-ItemProperty -LiteralPath $runKey -ErrorAction Stop
  $originalStartupProperty = $originalRunEntry.PSObject.Properties[$StartupName]
  if ($null -ne $originalStartupProperty) {
    $originalStartupExists = $true
    $originalStartupValue = [string]$originalStartupProperty.Value
  }
}

# Handshake with dashboard
$HandshakeUri = $dashboardOrigin + "/api/mind/pairing/handshake"
$body = @{
  code = $PairingCode
  publicKeyPem = $PublicKeyPem
  deviceName = $DeviceName
} | ConvertTo-Json

Write-Host "Registering device with dashboard (public key + pairing code only)..."
try {
  $resp = Invoke-RestMethod -Method Post -Uri $HandshakeUri -Body $body -ContentType "application/json" -MaximumRedirection 0 -TimeoutSec 10
} catch {
  throw "Handshake failed. Check the pairing code and dashboard URL. $($_.Exception.Message)"
}

if (-not $resp.ok) { throw "Handshake rejected: $($resp.error)" }

$configCommitted = $false
try {
if ([string]::IsNullOrWhiteSpace([string]$resp.deviceId) -or
    [string]::IsNullOrWhiteSpace([string]$resp.tokenId) -or
    [string]::IsNullOrWhiteSpace([string]$resp.token)) {
  throw "Handshake response was missing required device credentials."
}

# Local control plane shared secret (localhost only).
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 32
$rng.GetBytes($bytes)
$localAuth = [Convert]::ToBase64String($bytes)
$rng.Dispose()

$config = @{
  dashboardUrl = $dashboardOrigin
  deviceId = $resp.deviceId
  tokenId = $resp.tokenId
  token = $resp.token
  publicKeyFingerprint = $resp.publicKeyFingerprint
  scopes = $resp.scopes
  expiresAt = $resp.expiresAt
  deviceName = $DeviceName
  allowedRoots = @((Join-Path $env:USERPROFILE "MindWorkspace"))
  installedAt = (Get-Date).ToString("o")
  localControl = @{
    bindHost = "127.0.0.1"
    port = 17355
    authToken = $localAuth
  }
  kimiPath = $KimiPath
  nodePath = $NodePath
  pinnedOrigin = $dashboardOrigin
}
# The pairing token is scoped to signed device actions. Build jobs use a
# separate credential minted by the signed-in owner at /api/mind/pc/register.
if ($EnableBuildJobs) {
  $config.jobToken = $jobToken
  $jobToken = $null
}

# Write a same-directory temporary config and replace the prior file only after
# serialization succeeds, so a failed write cannot leave partial JSON behind.
try {
  $config | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ConfigTempPath -Encoding utf8 -ErrorAction Stop
  Set-UserOnlyAcl $ConfigTempPath "M"
  if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
    [System.IO.File]::Replace($ConfigTempPath, $ConfigPath, [System.Management.Automation.Language.NullString]::Value)
  } else {
    [System.IO.File]::Move($ConfigTempPath, $ConfigPath)
  }
  $configCommitted = $true
  Set-UserOnlyAcl $ConfigPath "M"
} catch {
  if (Test-Path -LiteralPath $ConfigTempPath) { Remove-Item -LiteralPath $ConfigTempPath -Force -ErrorAction SilentlyContinue }
  throw
}

# A successful new pairing represents explicit re-pairing; clear the old local
# stop marker only after the replacement config is safely persisted.
if (Test-Path -LiteralPath $FlagPath) {
  if (-not (Test-Path -LiteralPath $FlagPath -PathType Leaf)) { throw "The emergency-stop path is not a file." }
  Remove-Item -LiteralPath $FlagPath -Force -ErrorAction Stop
}

# User-visible Startup entry (CurrentUser Run key) - uninstall removes it
Set-ItemProperty -Path $runKey -Name $StartupName -Value $cmd

Write-Host "Installed Mind Command Local Agent under $AgentRoot"
Write-Host "Startup entry: $StartupName (current user only)"
Write-Host "Emergency stop: powershell -File `"$StopScript`""
Write-Host "Uninstall: powershell -File `"$(Join-Path $PSScriptRoot 'Uninstall-MindAgent.ps1')`""

# Start now
Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile","-WindowStyle","Hidden","-ExecutionPolicy","Bypass","-File",("`"" + $AgentScript + "`"")) | Out-Null
$rollbackJobToken = $null
} catch {
  # Roll back a successful pairing if any subsequent local install step fails.
  $installFailure = $_
  $newConfigPersisted = $configCommitted
  if (-not $newConfigPersisted -and -not [string]::IsNullOrWhiteSpace([string]$resp.tokenId) -and (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    try {
      $possibleNewConfig = Get-Content -Raw -LiteralPath $ConfigPath -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      $newConfigPersisted = [string]::Equals([string]$possibleNewConfig.tokenId, [string]$resp.tokenId, [StringComparison]::Ordinal)
    } catch {
      # Do not stop or overwrite an unidentifiable config; the remote credential is still revoked below.
    }
  }
  $localStopConfirmed = $false
  if ($newConfigPersisted) {
    try {
      & $StopScript -ReturnToCaller -LocalOnly
      $localStopConfirmed = $true
    } catch {
      Write-Warning "Local rollback stop was not confirmed; per-user state was retained for manual cleanup. $($_.Exception.Message)"
    }
  }

  try {
    if (-not $resp.token) { throw "Handshake response did not include a device token for rollback." }
    $rollbackUri = $dashboardOrigin + "/api/mind/pairing/stop"
    $rollbackBody = @{ token = $resp.token } | ConvertTo-Json
    $rollbackResponse = Invoke-RestMethod -TimeoutSec 10 -MaximumRedirection 0 -Method Post -Uri $rollbackUri -Body $rollbackBody -ContentType "application/json" -ErrorAction Stop
    if (-not $rollbackResponse.ok) { throw "The pairing stop endpoint did not confirm rollback." }
    Write-Warning "The failed install's paired device was revoked."
  } catch {
    Write-Warning "Server-side pairing rollback was not confirmed; revoke the device from the owner account. $($_.Exception.Message)"
  }

  if ($rollbackJobToken -and -not [string]::Equals([string]$rollbackJobToken, [string]$originalConfigJobToken, [StringComparison]::Ordinal)) {
    try {
      $jobRollbackUri = $dashboardOrigin + "/api/mind/pc/register?self=1"
      $jobRollback = Invoke-RestMethod -TimeoutSec 10 -MaximumRedirection 0 -Method Delete -Uri $jobRollbackUri -Headers @{ Authorization = "Bearer $rollbackJobToken" } -ErrorAction Stop
      if (-not $jobRollback.ok) { throw "The Build credential revoke endpoint did not confirm rollback." }
    } catch {
      Write-Warning "Build credential rollback was not confirmed; revoke that separate PC credential from the owner account. $($_.Exception.Message)"
    }
  } elseif ($rollbackJobToken) {
    Write-Warning "The supplied Build credential was already in the previous config and was preserved during rollback."
  }

  if ($newConfigPersisted -and $localStopConfirmed) {
    try {
      if ($runKey -and $cmd -and (Test-Path -LiteralPath $runKey)) {
        $runEntry = Get-ItemProperty -LiteralPath $runKey -ErrorAction Stop
        $startupProperty = $runEntry.PSObject.Properties[$StartupName]
        if ($null -ne $startupProperty -and [string]$startupProperty.Value -eq $cmd) {
          if ($originalStartupExists) {
            Set-ItemProperty -LiteralPath $runKey -Name $StartupName -Value $originalStartupValue -ErrorAction Stop
          } else {
            Remove-ItemProperty -LiteralPath $runKey -Name $StartupName -ErrorAction Stop
          }
        }
      }
    } catch {
      Write-Warning "Previous startup state could not be restored; the local stop flag remains in place. $($_.Exception.Message)"
    }

    try {
      $restorePreviousConfig = $false
      if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
        $savedConfig = Get-Content -Raw -LiteralPath $ConfigPath -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        $restorePreviousConfig = [string]::Equals([string]$savedConfig.tokenId, [string]$resp.tokenId, [StringComparison]::Ordinal)
      } elseif (-not (Test-Path -LiteralPath $ConfigPath)) {
        $restorePreviousConfig = $originalConfigExists
      }
      if ($restorePreviousConfig) {
        if (Test-Path -LiteralPath $ConfigTempPath) { Remove-Item -LiteralPath $ConfigTempPath -Force -ErrorAction Stop }
        if ($originalConfigExists) {
          [System.IO.File]::WriteAllText($ConfigTempPath, $originalConfigContent, [System.Text.Encoding]::UTF8)
          Set-UserOnlyAcl $ConfigTempPath "M"
          if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
            [System.IO.File]::Replace($ConfigTempPath, $ConfigPath, [System.Management.Automation.Language.NullString]::Value)
          } else {
            [System.IO.File]::Move($ConfigTempPath, $ConfigPath)
          }
          Set-UserOnlyAcl $ConfigPath "M"
          Write-Warning "Previous per-user config was restored; the emergency-stop marker remains in place."
        } elseif (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
          Remove-Item -LiteralPath $ConfigPath -Force -ErrorAction Stop
        }
      }
      if (Test-Path -LiteralPath $ConfigTempPath) { Remove-Item -LiteralPath $ConfigTempPath -Force -ErrorAction Stop }
    } catch {
      Write-Warning "Previous config could not be restored or temporary state removed; run the standalone uninstaller. $($_.Exception.Message)"
    }
  }

  Write-Warning "Installation failed after pairing. The local stop flag remains in place; cleanup or retry with a fresh pairing code."
  throw $installFailure
}
