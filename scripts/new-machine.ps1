# FleetCommand: compatibility wrapper for scripts/install.ps1.
# Run in PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts\new-machine.ps1 [-Download | -Clone] [-DryRun]
# Delegates directly to scripts/install.ps1 so the download and clone paths live in one place.
param(
  [switch]$Download,
  [switch]$Clone,
  [switch]$DryRun,
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ExtraArgs
)

$target = Join-Path $PSScriptRoot 'install.ps1'
if (-not (Test-Path $target)) {
  Write-Host "ERROR: Missing $target beside new-machine.ps1." -ForegroundColor Red
  Write-Host 'Next step: Run scripts\install.ps1 directly or use the one-line installer.' -ForegroundColor Yellow
  exit 1
}

& $target -Download:$Download -Clone:$Clone -DryRun:$DryRun @ExtraArgs
exit $LASTEXITCODE
