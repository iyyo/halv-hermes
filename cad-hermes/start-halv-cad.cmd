@echo off
setlocal
set "PROJECT_NODE=%NVM_HOME%\v24.22.3"
if not exist "%PROJECT_NODE%\corepack.cmd" (
    >&2 echo Node.js 24.22.3 with Corepack is required. Run: nvm install 24.22.3
    exit /b 1
)
set "PATH=%PROJECT_NODE%;%PATH%"
set "DSH_HOME=%~dp0apps\desktop\.desktop-dev\halv-cad-home"
set "DSH_DESKTOP_USER_DATA_DIR=%~dp0apps\desktop\.desktop-dev\electron-user-data"
set "HALV_DESKTOP_BRAND=1"
set "CAD_HERMES_KEY_FILE="
if not defined CAD_HERMES_ADMIN_URL set "CAD_HERMES_ADMIN_URL=http://127.0.0.1:8080"
set "DSH_DESKTOP_MAIN_INSPECT_PORT=9329"
set "DSH_DESKTOP_RENDERER_DEBUG_PORT=9322"
set "DSH_DESKTOP_HOST_INSPECT_PORT=9330"
if not defined HALV_CAD_DXF2DWG if exist "%LOCALAPPDATA%\OmniCAD\libredwg\dxf2dwg.exe" set "HALV_CAD_DXF2DWG=%LOCALAPPDATA%\OmniCAD\libredwg\dxf2dwg.exe"
if not defined HALV_CAD_DWGREAD if exist "%LOCALAPPDATA%\OmniCAD\libredwg\dwgread.exe" set "HALV_CAD_DWGREAD=%LOCALAPPDATA%\OmniCAD\libredwg\dwgread.exe"
pushd "%~dp0" || exit /b 1
call "%PROJECT_NODE%\corepack.cmd" pnpm run start:desktop
set "PROJECT_EXIT=%ERRORLEVEL%"
popd
exit /b %PROJECT_EXIT%
