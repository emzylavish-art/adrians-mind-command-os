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
  [Parameter(Mandatory = $true)][string]$DashboardUrl,
  [Parameter(Mandatory = $true)][string]$PairingCode,
  [string]$DeviceName = $env:COMPUTERNAME,
  [string]$KimiPath = "kimi",
  [string]$NodePath = "node",
  [switch]$EnableBuildJobs,
  [switch]$ForceAdmin
)

$ErrorActionPreference = "Stop"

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
$LogPath = Join-Path $AgentRoot "agent.log"
$AgentScript = Join-Path $AgentRoot "MindAgent.ps1"
$StopScript = Join-Path $AgentRoot "Emergency-Stop.ps1"
$KimiClientScript = Join-Path $AgentRoot "KimiAcpClient.mjs"
$StartupName = "MindCommandLocalAgent"

if ($ForceAdmin) {
  Write-Warning "Admin is not required for this install. Continuing as current user only."
}

New-Item -ItemType Directory -Force -Path $AgentRoot | Out-Null
New-Item -ItemType Directory -Force -Path $KeyDir | Out-Null

# Generate RSA keypair locally if missing (private key stays on disk, never uploaded).
$PrivPath = Join-Path $KeyDir "device_private.pem"
$PubPath = Join-Path $KeyDir "device_public.pem"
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
icacls $PrivPath /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "The private device key could not be restricted to this user." }

$PublicKeyPem = Get-Content -Raw -Path $PubPath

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
  $secureToken = Read-Host "Enter the separate Build agent token issued for this PC" -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
  try {
    $config.jobToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if (-not $config.jobToken.Trim()) { throw "A separate Build agent token is required." }
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  }
}
$config | ConvertTo-Json | Set-Content -Path $ConfigPath -Encoding utf8
icacls $ConfigPath /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "The config could not be restricted to this user." }

# Ensure workspace root exists (user-visible)
New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE "MindWorkspace") | Out-Null

# Copy agent + emergency-stop scripts next to config
Copy-Item -Force (Join-Path $PSScriptRoot "MindAgent.ps1") $AgentScript
Copy-Item -Force (Join-Path $PSScriptRoot "Emergency-Stop.ps1") $StopScript
Copy-Item -Force (Join-Path $PSScriptRoot "KimiAcpClient.mjs") $KimiClientScript

# Integrity manifest (sha256 of agent scripts) — agent refuses to run if hashes drift
function Get-Sha256([string]$Path) {
  $hash = Get-FileHash -Algorithm SHA256 -Path $Path
  return $hash.Hash.ToLowerInvariant()
}
# Fetch server-signed manifest (signature verified server-side via management key)
$manifestUri = $dashboardOrigin + "/api/mind/pairing/manifest"
try {
  $remote = Invoke-RestMethod -Method Get -Uri $manifestUri -MaximumRedirection 0 -TimeoutSec 10
} catch {
  throw "Could not fetch signed agent manifest from dashboard. $($_.Exception.Message)"
}
if (-not $remote.ok -or -not $remote.manifest) { throw "Dashboard did not return a signed agent manifest." }
$localHashes = @{
  "MindAgent.ps1" = (Get-Sha256 $AgentScript)
  "Emergency-Stop.ps1" = (Get-Sha256 $StopScript)
  "KimiAcpClient.mjs" = (Get-Sha256 $KimiClientScript)
  "Install-MindAgent.ps1" = (Get-Sha256 (Join-Path $PSScriptRoot "Install-MindAgent.ps1"))
  "Uninstall-MindAgent.ps1" = (Get-Sha256 (Join-Path $PSScriptRoot "Uninstall-MindAgent.ps1"))
}
foreach ($name in @("MindAgent.ps1", "Emergency-Stop.ps1", "KimiAcpClient.mjs", "Install-MindAgent.ps1", "Uninstall-MindAgent.ps1")) {
  $expected = $remote.manifest.files.$name
  if (-not $expected) { throw "Signed manifest missing $name" }
  if ($localHashes[$name].ToLowerInvariant() -ne $expected.ToLowerInvariant()) {
    throw "Agent file hash mismatch for $name — refusing to install (tamper/hijack)."
  }
}
# Server-side signature verification of the bundle we are about to run
$verifyUri = $dashboardOrigin + "/api/mind/pairing/manifest?op=verify"
$verifyBody = @{ manifest = $remote.manifest; localFiles = $localHashes } | ConvertTo-Json -Depth 6
$verified = Invoke-RestMethod -Method Post -Uri $verifyUri -Body $verifyBody -ContentType "application/json" -MaximumRedirection 0 -TimeoutSec 10
if (-not $verified.ok) { throw "Manifest signature verification failed: $($verified.error)" }
$remote.manifest | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $AgentRoot "agent.manifest.json") -Encoding utf8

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
