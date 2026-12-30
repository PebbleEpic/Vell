@echo off
setlocal DisableDelayedExpansion
where.exe node.exe >nul 2>nul || (
  echo Vell requires Node.js 22.18 or newer.
  exit /b 1
)
node.exe "%~dp0scripts\install.mjs" %*
exit /b %errorlevel%
