@echo off
set SCRIPT_DIR=%~dp0
set TARGET_VBS=%SCRIPT_DIR%start-backend-silent.vbs
set SHORTCUT_PATH=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\SQLHawkEye-Backend.lnk

powershell -NoProfile -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$s = $ws.CreateShortcut('%SHORTCUT_PATH%'); " ^
  "$s.TargetPath = 'wscript.exe'; " ^
  "$s.Arguments = '\"%TARGET_VBS%\"'; " ^
  "$s.WorkingDirectory = '%SCRIPT_DIR%'; " ^
  "$s.Save()"

if exist "%SHORTCUT_PATH%" (
    echo [OK] Auto-start installed!
    echo Backend will run silently in background on Windows login.
    echo Starting backend now...
    wscript.exe "%TARGET_VBS%"
    echo Ready. App available at http://localhost:4000
) else (
    echo [ERROR] Failed to create startup shortcut.
)
pause
