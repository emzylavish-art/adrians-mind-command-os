[CmdletBinding()]
param(
  [switch]$SkipOnboard
)

$ErrorActionPreference = "Stop"
$RequiredNode = [version]"24.22.1"
$PinnedOpenClaw = "2026.12.7"

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  throw "Node.js $RequiredNode or newer is required. Install the current Node.js 24 LTS release, reopen PowerShell, and run this installer again."
}

$nodeText = (& node --version).Trim().TrimStart("v")
try { $nodeVersion = [version]$nodeText } catch { throw "Could not parse Node.js version: $nodeText" }
if ($nodeVersion -lt $RequiredNode) {
  throw "Node.js $RequiredNode or newer is required by this pinned OpenClaw integration. Detected $nodeVersion."
}

$npm = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npm) { throw "npm was not found with Node.js. Repair the Node.js installation and retry." }

$openclaw = Get-Command openclaw -ErrorAction SilentlyContinue
if (-not $openclaw) {
  Write-Host "Installing the MIT-licensed OpenClaw CLI version $PinnedOpenClaw on this computer..."
  & npm install --global "openclaw@$PinnedOpenClaw"
  if ($LASTEXITCODE -ne 0) { throw "OpenClaw installation failed. No Mind OS files were changed." }
  $openclaw = Get-Command openclaw -ErrorAction SilentlyContinue
}
if (-not $openclaw) { throw "OpenClaw was not found after installation." }

Write-Host ""
Write-Host "Installed OpenClaw:"
& openclaw --version
if ($LASTEXITCODE -ne 0) { throw "The OpenClaw CLI did not start correctly." }

$configPath = Join-Path $HOME ".openclaw/openclaw.json"
if (-not (Test-Path -LiteralPath $configPath)) {
  if (-not $SkipOnboard) {
    Write-Host ""
    Write-Host "Starting the official first-run setup. Choose a local model or an API provider you already have."
    & openclaw onboard
    if ($LASTEXITCODE -ne 0) { throw "OpenClaw onboarding did not complete." }
  } else {
    Write-Host "No OpenClaw configuration exists yet. Run: openclaw onboard"
  }
} else {
  Write-Host "Existing OpenClaw configuration found at $configPath"
  Write-Host "It was not overwritten. Merge the Adrian Research agent settings from docs/integrations/openclaw-local.md."
}

Write-Host ""
Write-Host "Next: configure the dedicated read-only agent and loopback Gateway as documented in docs/integrations/openclaw-local.md."
Write-Host "Then start the Gateway with: openclaw gateway"
Write-Host "In a second PowerShell window set OPENCLAW_GATEWAY_TOKEN for this local session and run: npm run openclaw:bridge"
Write-Host "No VPS, paid service, repository write permission, or production change was created by this installer."
