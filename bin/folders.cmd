@echo off
setlocal
set "SCRIPT=%~dp0folders.ps1"
pwsh -NoProfile -File "%SCRIPT%" %*
exit /b %ERRORLEVEL%
