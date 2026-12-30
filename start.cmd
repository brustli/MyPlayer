@echo off
setlocal
cd /d "%~dp0"
if not exist ".tools\node\node.exe" (
  node scripts\setup.cjs
  if errorlevel 1 goto failed
)
".tools\node\node.exe" scripts\setup.cjs
if errorlevel 1 goto failed
set "PATH=%CD%\.tools\node;%PATH%"
".tools\node\node.exe" ".tools\node\node_modules\npm\bin\npm-cli.js" run build
if errorlevel 1 goto failed
".tools\node\node.exe" scripts\launch.cjs
if errorlevel 1 goto failed
exit /b 0
:failed
echo.
echo MyPlayer startup failed. See the message above.
pause
exit /b 1
