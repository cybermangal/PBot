@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
set "PBOT_NODE_EXE=runtime\node.exe"
if not exist "PBot-players.pbot" (
  echo Place PBot-players.pbot next to import-players.bat and try again.
  goto :fail
)
if exist "runtime\node.exe" goto :run
if not exist "VERSION" if exist "scripts\resolve-node.bat" (
  call "scripts\resolve-node.bat"
  if not errorlevel 1 goto :run
)
echo Missing runtime\node.exe. Extract the entire PBot portable ZIP again.
goto :fail

:run
"%PBOT_NODE_EXE%" "scripts\import-player-directory.js" --file "PBot-players.pbot"
if errorlevel 1 goto :fail
popd
pause
exit /b 0

:fail
popd
pause
exit /b 1
