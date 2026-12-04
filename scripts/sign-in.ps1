<#
  sign-in.ps1 : signs in to YOUR OWN ChatGPT (Codex) or Claude account for the optional cloud reply
  models. The sign-in opens in your browser and is stored by that program on this PC only.
  Nothing is copied from any other computer. Usage:
    powershell -ExecutionPolicy Bypass -File scripts\sign-in.ps1 -Provider codex
    powershell -ExecutionPolicy Bypass -File scripts\sign-in.ps1 -Provider claude
#>
param([Parameter(Mandatory = $true)][ValidateSet('codex', 'claude')][string]$Provider, [switch]$Status)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
if ($Provider -eq 'codex') {
  $cli = Join-Path $Root 'node_modules\@openai\codex\bin\codex.js'
  if (-not (Test-Path $cli)) { Write-Host 'Codex is not installed. Run setup first.' -ForegroundColor Red; exit 1 }
  if ($Status) { & node $cli login status } else { & node $cli login }
} else {
  $exe = Join-Path $Root 'node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe'
  if (-not (Test-Path $exe)) { Write-Host 'Claude is not installed. Run setup first.' -ForegroundColor Red; exit 1 }
  if ($Status) { & $exe auth status } else { & $exe auth login }
}
exit $LASTEXITCODE
