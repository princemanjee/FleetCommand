# Runs the livestore-probe mod once in this PC's open Herdr window (task P26.SS1.SH1.T1).
# Usage: powershell -NoProfile -File run-probe.ps1 <ws or wss URL> [rounds]
param([string]$Url, [int]$Rounds = 100)
$appHome = Join-Path $env:USERPROFILE ".config\herdr-app"
$herdr = Join-Path $env:LOCALAPPDATA "Programs\herdr-app\herdr-app.exe"
$result = Join-Path $appHome "livestore-probe-result.json"
$target = Join-Path $appHome "mods\livestore-probe\target.json"
Remove-Item $result -ErrorAction SilentlyContinue
$json = @{ url = $Url; rounds = $Rounds } | ConvertTo-Json -Compress
[System.IO.File]::WriteAllText($target, $json)
Start-Sleep -Seconds 2
& $herdr do mod.open '{\"name\":\"livestore-probe\"}' | Out-Null
for ($i = 0; $i -lt 45 -and -not (Test-Path $result); $i++) { Start-Sleep -Seconds 1 }
if (Test-Path $result) { Get-Content $result -Raw } else { "no result after 45 s" }
Start-Sleep -Seconds 3
(& $herdr status | Out-String)
