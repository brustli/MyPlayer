@echo off
setlocal
cd /d "%~dp0"
if not exist ".tools\node\node.exe" (
  node scripts\setup.cjs
  if errorlevel 1 exit /b 1
)
set "PATH=%CD%\.tools\node;%PATH%"
".tools\node\node.exe" ".tools\node\node_modules\npm\bin\npm-cli.js" run check
if errorlevel 1 exit /b 1
if /i "%~1"=="--smoke" (
  ".tools\node\node.exe" scripts\launch.cjs --smoke-test
  if errorlevel 1 exit /b 1
  ".tools\node\node.exe" scripts\launch.cjs --startup-smoke
  if errorlevel 1 exit /b 1
)
if /i "%~1"=="--window" (
  ".tools\node\node.exe" scripts\window-smoke.cjs
  if errorlevel 1 exit /b 1
)
if /i "%~1"=="--library" (
  ".tools\node\node.exe" scripts\launch.cjs --p1-smoke
  if errorlevel 1 exit /b 1
)
if /i "%~1"=="--queue" (
  ".tools\node\node.exe" scripts\launch.cjs --p2-smoke
  if errorlevel 1 exit /b 1
)
if /i "%~1"=="--preview" (
  ".tools\node\node.exe" scripts\launch.cjs --p3-smoke
  if errorlevel 1 exit /b 1
)
if /i "%~1"=="--preview-gpu" (
  ".tools\node\node.exe" scripts\launch.cjs --p3-gpu-smoke
  if errorlevel 1 exit /b 1
)
if /i "%~1"=="--organization" (
  ".tools\node\node.exe" scripts\launch.cjs --p4-smoke
  if errorlevel 1 exit /b 1
)
if /i "%~1"=="--files" (
  ".tools\node\node.exe" scripts\launch.cjs --p5-smoke
  if errorlevel 1 exit /b 1
)
exit /b 0
