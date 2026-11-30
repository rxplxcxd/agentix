$ErrorActionPreference = 'Stop'
$siteUrl = 'https://rxplxcxd.github.io/agentix/'
$origin = 'https://rxplxcxd.github.io'
$port = 4318
$dataDir = Join-Path $env:LOCALAPPDATA 'FreiraumAgent'

function Show-SetupMessage([string]$message, [string]$title = 'Freiraum') {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($message, $title, 'OK', 'Information') | Out-Null
}

try {
  Set-Location -LiteralPath $PSScriptRoot
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node) {
    Start-Process 'https://nodejs.org/en/download'
    Show-SetupMessage 'Node.js 22 oder neuer wird benötigt. Installiere es über die geöffnete offizielle Webseite. Danach diese Startdatei erneut doppelklicken.' 'Einmalige Vorbereitung'
    exit 1
  }
  $versionText = (& $node.Source --version).Trim().TrimStart('v')
  $nodeVersion = [version]$versionText
  if ($nodeVersion.Major -lt 22) {
    Start-Process 'https://nodejs.org/en/download'
    Show-SetupMessage "Gefunden wurde Node.js $versionText. Bitte installiere Node.js 22 oder neuer und starte Freiraum danach erneut." 'Node.js aktualisieren'
    exit 1
  }

  $headers = @{ Origin = $origin }
  try {
    $running = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/status" -Headers $headers -TimeoutSec 2
    if ($running.version -eq '0.3.0') {
      Start-Process $siteUrl
      exit 0
    }
    Show-SetupMessage "Auf Port $port läuft bereits eine ältere Version des PC-Dienstes ($($running.version)). Schließe das alte PC-Dienst-Fenster einmal und starte danach diese Datei erneut." 'Update erforderlich'
    exit 1
  } catch {
    $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener) {
      Show-SetupMessage "Port $port wird bereits von einem anderen Programm verwendet. Beende dieses Programm oder ändere den Port, bevor du Freiraum startest." 'Port belegt'
      exit 1
    }
  }

  New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
  $env:FREIRAUM_ALLOWED_ORIGINS = "$origin,http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173"
  $stdoutLog = Join-Path $dataDir 'worker.log'
  $stderrLog = Join-Path $dataDir 'worker-error.log'
  Start-Process -FilePath $node.Source -ArgumentList @('worker/server.mjs') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog | Out-Null

  $ready = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    Start-Sleep -Milliseconds 250
    try {
      $status = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/status" -Headers $headers -TimeoutSec 2
      if ($status.version -eq '0.3.0') { $ready = $true; break }
    } catch { }
  }
  if (-not $ready) {
    Show-SetupMessage "Der lokale PC-Dienst konnte nicht gestartet werden. Details stehen in $stderrLog" 'Start fehlgeschlagen'
    exit 1
  }

  Start-Process $siteUrl
} catch {
  Show-SetupMessage "Freiraum konnte nicht gestartet werden.`n`n$($_.Exception.Message)" 'Freiraum Startfehler'
  exit 1
}
