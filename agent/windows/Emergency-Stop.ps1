<#
.SYNOPSIS
  Local emergency stop: revoke device token on the server and kill the agent process tree.
  Model / agent instructions cannot override this script.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = "Continue"
$AgentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
$ConfigPath = Join-Path $AgentRoot "config.json"
$FlagPath = Join-Path $AgentRoot "EMERGENCY_STOP"

# Local flag checked before every model-driven step
Set-Content -Path $FlagPath -Value ((Get-Date).ToString("o")) -Encoding ascii

if (Test-Path $ConfigPath) {
  try {
    $cfg = Get-Content -Raw $ConfigPath | ConvertFrom-Json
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
      try {
        $revoke = $dashboardOrigin + "/api/mind/pc/register?self=1"
        Invoke-RestMethod -TimeoutSec 5 -MaximumRedirection 0 -Method Delete -Uri $revoke -Headers @{ Authorization = "Bearer $jobToken" } -ErrorAction Stop | Out-Null
      } catch { Write-Warning "Build credential revocation was not confirmed. Revoke the enrollment from the owner account." }
    }
    $uri = $dashboardOrigin + "/api/mind/pairing/stop"
    $body = @{ token = $cfg.token } | ConvertTo-Json
    Invoke-RestMethod -TimeoutSec 5 -MaximumRedirection 0 -Method Post -Uri $uri -Body $body -ContentType "application/json" -ErrorAction Stop | Out-Null
  } catch {
    Write-Warning "Server revoke may have failed; local stop flag is still set. $($_.Exception.Message)"
  }
}

Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ForEach-Object {
  if ($_.CommandLine -and $_.CommandLine.IndexOf((Join-Path $AgentRoot "MindAgent.ps1"), [StringComparison]::OrdinalIgnoreCase) -ge 0 -and $_.ProcessId -ne $PID) {
    # Stop the process tree, including a child Kimi/terminal worker.
    & taskkill.exe /PID $_.ProcessId /T /F | Out-Null
  }
}
Write-Host "Emergency stop engaged. Clear it from the dashboard, then re-pair."
