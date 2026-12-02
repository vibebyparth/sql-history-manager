@echo off
set SHORTCUT_PATH=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\SQLHawkEye-Backend.lnk
if exist "%SHORTCUT_PATH%" (
    del "%SHORTCUT_PATH%"
    echo [OK] Auto-start removed from Windows Startup.
) else (
    echo Auto-start was not installed.
)
pause
