@echo off
deno run --allow-run "%~dp0roles.js" %*
exit /b %errorlevel%
