@echo off
setlocal
set "FREIRAUM_PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%FREIRAUM_PS%" set "FREIRAUM_PS=%SystemRoot%\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%FREIRAUM_PS%" (
  echo Windows PowerShell wurde nicht gefunden. Bitte Windows PowerShell aktivieren und erneut starten.
  pause
  exit /b 1
)

"%FREIRAUM_PS%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-freiraum.ps1"
set "FREIRAUM_EXIT=%ERRORLEVEL%"
if not "%FREIRAUM_EXIT%"=="0" (
  echo.
  echo Freiraum konnte nicht gestartet werden. Lies die Meldung oben und pruefe TROUBLESHOOTING.md.
  pause
)
exit /b %FREIRAUM_EXIT%
