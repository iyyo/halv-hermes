@echo off
setlocal
set "PROJECT_NODE=%NVM_HOME%\v24.22.3"
if not exist "%PROJECT_NODE%\node.exe" (
    >&2 echo Node.js 24.22.3 is missing. Install it with: nvm install 24.22.3
    exit /b 1
)
set "PATH=%PROJECT_NODE%;%~dp0;%PATH%"
pushd "%~dp0" || exit /b 1
call "%PROJECT_NODE%\corepack.cmd" pnpm %*
set "PROJECT_EXIT=%ERRORLEVEL%"
popd
exit /b %PROJECT_EXIT%
