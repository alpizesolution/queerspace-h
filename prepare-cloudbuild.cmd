@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0prepare-cloudbuild.ps1"
set "result=%ERRORLEVEL%"
popd
exit /b %result%
