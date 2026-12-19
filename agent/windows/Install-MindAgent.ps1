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
    throw "Agent file hash mismatch for $name — refusing to install (tamper/hijack)."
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
    throw "Installed agent file hash mismatch for $name — refusing to pair."
  }
}
$AgentManifestPath = Join-Path $AgentRoot "agent.manifest.json"
$remote.manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $AgentManifestPath -Encoding utf8
Set-UserOnlyAcl $AgentManifestPath "M"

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
    [System.IO.File]::Replace($ConfigTempPath, $ConfigPath, $null)
  } else {
    [System.IO.File]::Move($ConfigTempPath, $ConfigPath)
  }
  Set-UserOnlyAcl $ConfigPath "M"
} catch {
  if (Test-Path -LiteralPath $ConfigTempPath) { Remove-Item -LiteralPath $ConfigTempPath -Force -ErrorAction SilentlyContinue }
  throw
}

# User-visible Startup entry (CurrentUser Run key) — uninstall removes it
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$psFull = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
$cmd = "`"$psFull`" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$AgentScript`""
Set-ItemProperty -Path $runKey -Name $StartupName -Value $cmd

Write-Host "Installed Mind Command Local Agent under $AgentRoot"
Write-Host "Startup entry: $StartupName (current user only)"
Write-Host "Emergency stop: powershell -File `"$StopScript`""
Write-Host "Uninstall: powershell -File `"$(Join-Path $PSScriptRoot 'Uninstall-MindAgent.ps1')`""

# Start now
Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile","-WindowStyle","Hidden","-ExecutionPolicy","Bypass","-File",("`"" + $AgentScript + "`"")) | Out-Null
