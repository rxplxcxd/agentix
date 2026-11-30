$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js fehlt. Installiere Node.js 22 oder neuer von https://nodejs.org/.' -ForegroundColor Red
  exit 1
}

$originInput = Read-Host 'PWA-Origin, z. B. https://BENUTZER.github.io (Enter = lokale Entwicklung)'
$origins = @('http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173')
if (-not [string]::IsNullOrWhiteSpace($originInput)) {
  try { $originUri = [Uri]::new($originInput.Trim()) }
  catch { Write-Host 'Ungueltige Origin. Beispiel: https://BENUTZER.github.io' -ForegroundColor Red; exit 1 }
  if (-not $originUri.IsAbsoluteUri -or $originUri.Scheme -notin @('https', 'http') -or $originUri.AbsolutePath -ne '/' -or $originUri.Query -or $originUri.Fragment) {
    Write-Host 'Bitte nur Scheme und Host eingeben, ohne Repository-Pfad. Beispiel: https://BENUTZER.github.io' -ForegroundColor Red
    exit 1
  }
  $origins += $originUri.GetLeftPart([UriPartial]::Authority)
}
$env:FREIRAUM_ALLOWED_ORIGINS = ($origins | Select-Object -Unique) -join ','

Write-Host 'Der Worker bindet ausschliesslich an 127.0.0.1.' -ForegroundColor Cyan
Write-Host 'API-Schluessel und Pairing-Code nicht in Chats oder GitHub ablegen.' -ForegroundColor Yellow
Write-Host 'Beim ersten Start wirst du im Terminal nach einem neuen lokalen Speicherpasswort gefragt.' -ForegroundColor Cyan
npm run worker
