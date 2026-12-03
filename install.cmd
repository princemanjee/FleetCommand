@echo off
setlocal

REM FleetCommand: Command Prompt fallback installer for Windows (PC).
REM Use when security software blocks PowerShell's "irm ... | iex":
REM   curl.exe -fsSLo install.cmd https://cv.princerehman.com/FleetCommand/install.cmd && install.cmd && del install.cmd
REM
REM Any arguments (such as --dry-run, --download, --clone) are passed through to install.ps1.
REM Set FLEET_INSTALLER_URL to fetch install.ps1 from an alternate URL (for testing).

set "INSTALLER_URL=https://cv.princerehman.com/FleetCommand/install.ps1"
set "CURL_PROTOCOL=--proto =https --tlsv1.2"
set "LOCAL_SCRIPT=%~dp0install.ps1"

set "USE_LOCAL="
if not defined FLEET_INSTALLER_URL if exist "%LOCAL_SCRIPT%" set "USE_LOCAL=1"
if defined USE_LOCAL powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%LOCAL_SCRIPT%" %*
if defined USE_LOCAL exit /b %ERRORLEVEL%

if defined FLEET_INSTALLER_URL (
    set "INSTALLER_URL=%FLEET_INSTALLER_URL%"
    set "CURL_PROTOCOL=--proto =http,https"
)

set "INSTALLER_PATH=%TEMP%\fleetcommand-install-%RANDOM%-%RANDOM%.ps1"

curl.exe --fail --silent --show-error --location --connect-timeout 30 %CURL_PROTOCOL% --output "%INSTALLER_PATH%" -- "%INSTALLER_URL%"
if errorlevel 1 (
    echo ERROR: Could not download install.ps1 from %INSTALLER_URL%.
    echo Next step: Check your network connection or download scripts\install.ps1 from the FleetCommand repository.
    del /f /q "%INSTALLER_PATH%" >nul 2>&1
    exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%INSTALLER_PATH%" %*
set "INSTALLER_EXIT=%ERRORLEVEL%"
del /f /q "%INSTALLER_PATH%" >nul 2>&1
exit /b %INSTALLER_EXIT%
