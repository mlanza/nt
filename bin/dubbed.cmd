@echo off
deno run --allow-run --allow-env "%~dp0dubbed.js" %*
exit /b %errorlevel%
