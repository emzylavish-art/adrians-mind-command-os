<#
.SYNOPSIS
  Stops and removes the Mind Command local companion agent for the current user.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$AgentRoot = Join-Path $env:LOCALAPPDATA "MindCommandAgent"
$StartupName = "MindCommandLocalAgent"
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"

try {
  # Engage the local stop flag, terminate the process tree, and attempt remote
  # revocation before removing either copy of the stop helper or its config.
  if (Test-Path -LiteralPath $AgentRoot) {
    $stopScript = Join-Path $AgentRoot "Emergency-Stop.ps1"
    if (-not (Test-Path -LiteralPath $stopScript -PathType Leaf)) {
      $stopScript = Join-Path $PSScriptRoot "Emergency-Stop.ps1"
    }
    if (-not (Test-Path -LiteralPath $stopScript -PathType Leaf)) {
      throw "Emergency-Stop.ps1 is missing; refusing to remove the agent while it may still be running."
    }
    & $stopScript -ReturnToCaller
  }

  # Remove and verify the current-user startup entry; do not silently leave a
  # broken or unexpected autostart behind.
  if (Test-Path -LiteralPath $runKey) {
    $runEntry = Get-ItemProperty -LiteralPath $runKey -ErrorAction Stop
    if ($runEntry.PSObject.Properties.Name -contains $StartupName) {
      Remove-ItemProperty -LiteralPath $runKey -Name $StartupName -ErrorAction Stop
    }
    $runEntry = Get-ItemProperty -LiteralPath $runKey -ErrorAction Stop
    if ($runEntry.PSObject.Properties.Name -contains $StartupName) {
      throw "The current-user startup entry could not be removed."
    }
  }

  if (Test-Path -LiteralPath $AgentRoot) {
    Remove-Item -LiteralPath $AgentRoot -Recurse -Force -ErrorAction Stop
  }
  if (Test-Path -LiteralPath $AgentRoot) {
    throw "Per-user agent data remains at $AgentRoot."
  }

  Write-Host "Mind Command Local Agent uninstalled; the current-user startup entry and per-user agent data are removed."
  exit 0
} catch {
  [Console]::Error.WriteLine("Uninstall failed; cleanup is incomplete: " + $_.Exception.Message)
  exit 1
}
