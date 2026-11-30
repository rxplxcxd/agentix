$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js fehlt. Installiere Node.js 22 oder neuer von https://nodejs.org/ und starte diese Datei danach erneut.' -ForegroundColor Red
  exit 1
}

if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules'))) {
  Write-Host 'Installiere Projektabhaengigkeiten (npm ci)...' -ForegroundColor Cyan
  npm ci
  if ($LASTEXITCODE -ne 0) { Write-Host 'Installation fehlgeschlagen.' -ForegroundColor Red; exit $LASTEXITCODE }
}

Write-Host 'Starte Freiraum nur auf diesem PC: http://127.0.0.1:5173' -ForegroundColor Green
Write-Host 'Diese Adresse im Browser verwenden. index.html nicht direkt oeffnen.' -ForegroundColor Yellow
npm run dev -- --open
