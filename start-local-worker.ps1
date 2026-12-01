# Agentix – optionaler lokaler Worker (Windows). Doppelklick auf start-local-worker.bat.
# Liest agentix-local.env (in den Agentix-Einstellungen herunterladen) und startet denselben Runner wie in der Cloud.
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host 'Node.js 22 oder neuer fehlt: https://nodejs.org/ installieren und erneut starten.'; Read-Host 'Enter zum Beenden'; exit 1 }
$envFile = Join-Path $PSScriptRoot 'agentix-local.env'
if (-not (Test-Path $envFile)) { $envFile = Join-Path $env:USERPROFILE 'Downloads\agentix-local.env' }
if (-not (Test-Path $envFile)) { Write-Host 'agentix-local.env nicht gefunden. In Agentix: Einstellungen -> Optionaler lokaler Worker -> Konfiguration herunterladen.'; Read-Host 'Enter zum Beenden'; exit 1 }
Get-Content $envFile | Where-Object { $_ -match '^[A-Z_]+=' } | ForEach-Object { $name, $value = $_ -split '=', 2; [Environment]::SetEnvironmentVariable($name, $value, 'Process') }
if (-not $env:AGENTIX_DAEMON) { $env:AGENTIX_DAEMON = '1' }
$workspace = Join-Path $env:USERPROFILE 'AgentixWorkspace'
New-Item -ItemType Directory -Force -Path $workspace | Out-Null
$env:AGENTIX_WORKSPACE = $workspace
Write-Host "Agentix lokaler Worker startet (Arbeitsordner: $workspace). Fenster offen lassen; Strg+C beendet."
node "$PSScriptRoot\public\runner\agentix-runner.mjs"
Read-Host 'Worker beendet. Enter zum Schließen'
