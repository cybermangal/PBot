@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || (
  echo [start-ui] Cannot open the Pbot folder. Extract the entire ZIP into a writable folder.
  pause >nul
  exit /b 1
)

rem The portable build must work without PATH, npm, winget or a setup step.
if exist "runtime\node.exe" (
  set "PBOT_NODE_EXE=runtime\node.exe"
  set "NODE_OPTIONS="
  set "NODE_PATH="
  goto :run
)
if exist "VERSION" goto :incomplete
if not exist "scripts\resolve-node.bat" goto :incomplete

rem A source checkout can still use the developer's Node.js installation.
call "scripts\resolve-node.bat"
if not errorlevel 1 goto :run

echo [start-ui] Source checkout requires Node.js with npm. Use setup.bat or the portable ZIP.
goto :fail

:incomplete
echo [start-ui] Missing runtime\node.exe. Extract the entire Pbot portable ZIP again.
goto :fail

:run
echo [start-ui] Starting Pbot. Please keep this window open.
"%PBOT_NODE_EXE%" "scripts\ui-server.js" %*
set "PBOT_EXIT_CODE=%errorlevel%"
popd
if "%PBOT_EXIT_CODE%"=="0" exit /b 0

echo.
echo [start-ui] The server stopped with exit code %PBOT_EXIT_CODE%.
echo [start-ui] The error is shown above. Press any key to close this window.
pause >nul
exit /b %PBOT_EXIT_CODE%

:fail
popd
echo.
echo [start-ui] Press any key to close this window.
pause >nul
exit /b 1
