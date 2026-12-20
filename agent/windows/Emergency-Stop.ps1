<#
.SYNOPSIS
  Local emergency stop: set the stop flag, terminate this user's agent process tree,
  then attempt server-side credential revocation.
  Model / agent instructions cannot override this script.
#>
[CmdletBinding()]
param(
  [switch]$ReturnToCaller,
  [switch]$LocalOnly
)

$ErrorActionPreference = "Stop"
$AgentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
$ConfigPath = Join-Path $AgentRoot "config.json"
$FlagPath = Join-Path $AgentRoot "EMERGENCY_STOP"
$AgentScript = Join-Path $AgentRoot "MindAgent.ps1"

try {
  # Stop locally before any network call so an unreachable dashboard cannot delay
  # termination of the worker. Creating the directory also makes a standalone
  # stop attempt safe when an install was interrupted before config generation.
  New-Item -ItemType Directory -Force -Path $AgentRoot | Out-Null
  Set-Content -LiteralPath $FlagPath -Value ((Get-Date).ToString("o")) -Encoding ascii -ErrorAction Stop

  # Kill only the agent launched from this per-user install, including child work.
  $processes = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -OperationTimeoutSec 15 -ErrorAction Stop | Where-Object {
    $_.CommandLine -and $_.CommandLine.IndexOf($AgentScript, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $_.ProcessId -ne $PID
  })
  foreach ($process in $processes) {
    & taskkill.exe /PID $process.ProcessId /T /F | Out-Null
    if ($LASTEXITCODE -ne 0) {
      $stillRunning = Get-CimInstance Win32_Process -Filter "ProcessId = $($process.ProcessId)" -OperationTimeoutSec 15 -ErrorAction Stop
      if ($stillRunning) { throw "Could not terminate the local agent process tree (PID $($process.ProcessId))." }
    }
  }
  $remaining = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -OperationTimeoutSec 15 -ErrorAction Stop | Where-Object {
    $_.CommandLine -and $_.CommandLine.IndexOf($AgentScript, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $_.ProcessId -ne $PID
  })
  if ($remaining.Count -gt 0) { throw "The local agent process is still running after emergency stop." }

  # Normal emergency stop revokes server credentials only after local termination.
  # Installer rollback passes -LocalOnly, then revokes the handshake token directly.
  $serverRevokeConfirmed = $true
  if (-not $LocalOnly -and (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    try {
      $cfg = Get-Content -Raw -LiteralPath $ConfigPath -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      $dashUri = [Uri]$cfg.dashboardUrl
      $isLocal = $dashUri.Host -in @("localhost", "127.0.0.1", "[::1]")
      if (-not $dashUri.IsAbsoluteUri -or $dashUri.UserInfo -or $dashUri.AbsolutePath -ne "/" -or $dashUri.Query -or $dashUri.Fragment -or
          ($dashUri.Scheme -ne "https" -and -not ($dashUri.Scheme -eq "http" -and $isLocal))) { throw "Invalid dashboard origin." }
      $dashboardOrigin = $dashUri.GetLeftPart([UriPartial]::Authority)
      if ($null -ne $cfg.pinnedOrigin) {
        $pinUri = [Uri]$cfg.pinnedOrigin
        if (-not $pinUri.IsAbsoluteUri -or $pinUri.UserInfo -or $pinUri.AbsolutePath -ne "/" -or $pinUri.Query -or $pinUri.Fragment -or
            $pinUri.GetLeftPart([UriPartial]::Authority) -ne $dashboardOrigin) { throw "Dashboard does not match the pinned origin." }
      }
      $jobToken = if ($cfg.jobToken) { $cfg.jobToken } elseif (-not $cfg.tokenId) { $cfg.token } else { $null }
      if ($jobToken) {
        $jobRevokeUri = $dashboardOrigin + "/api/mind/pc/register?self=1"
        $jobRevoke = Invoke-RestMethod -TimeoutSec 5 -MaximumRedirection 0 -Method Delete -Uri $jobRevokeUri -Headers @{ Authorization = "Bearer $jobToken" } -ErrorAction Stop
        if ($jobRevoke.ok -eq $false) { throw "Build credential revocation was not confirmed." }
      }
      if ($cfg.token) {
        $stopUri = $dashboardOrigin + "/api/mind/pairing/stop"
        $stopBody = @{ token = $cfg.token } | ConvertTo-Json
        $stopResponse = Invoke-RestMethod -TimeoutSec 5 -MaximumRedirection 0 -Method Post -Uri $stopUri -Body $stopBody -ContentType "application/json" -ErrorAction Stop
        if ($stopResponse.ok -eq $false) { throw "Device credential revocation was not confirmed." }
      }
    } catch {
      $serverRevokeConfirmed = $false
      Write-Warning "Server revocation was not confirmed; the local stop flag and process termination are in effect. Revoke credentials from the owner account. $($_.Exception.Message)"
    }
  }

  Write-Host "Emergency stop engaged locally. Clear it from the dashboard, then re-pair."
  if ($LocalOnly) { Write-Host "Server revocation was skipped for local install rollback." }
  elseif (-not $serverRevokeConfirmed) { Write-Warning "Remote credential revocation remains unconfirmed." }
} catch {
  if ($ReturnToCaller) { throw }
  [Console]::Error.WriteLine("Emergency stop failed locally: " + $_.Exception.Message)
  exit 1
}

if (-not $ReturnToCaller) { exit 0 }
