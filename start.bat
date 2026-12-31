@echo off
setlocal
cd /d "%~dp0"

set "PORT=8000"
if not "%~1"=="" set "PORT=%~1"

where powershell >nul 2>nul
if errorlevel 1 (
  echo [ERROR] PowerShell not found. Please make sure Windows PowerShell is available.
  pause
  exit /b 1
)

echo ============================================================
echo   Smart Home - One-click Start
echo   URL: http://127.0.0.1:%PORT%
echo   First run installs dependencies and builds the frontend...
echo   Demo accounts: admin root / 123456, user user / 123456
echo ============================================================

if not defined SMART_HOME_NO_BROWSER (
  start "" /min powershell -NoProfile -Command "for($i=0;$i -lt 150;$i++){ try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:%PORT%' -TimeoutSec 2 | Out-Null; Start-Process 'http://127.0.0.1:%PORT%'; break } catch { Start-Sleep -Seconds 2 } }"
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1" -Port %PORT%
if errorlevel 1 (
  echo.
  echo [ERROR] Startup failed. Please check the messages above.
  pause
)

endlocal
