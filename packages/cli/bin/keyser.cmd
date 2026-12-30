@echo off
rem Launcher for Windows: runs the CLI with the Bun that scripts\install.ps1 set up, or one already on PATH.
setlocal
set "root=%~dp0..\..\.."
set "bun=%root%\.bun\bin\bun.exe"
if exist "%bun%" goto run
set "bun=bun"
where /q bun
if not errorlevel 1 goto run
echo keyser: Bun is not installed. Run: powershell -ExecutionPolicy Bypass -File "%root%\scripts\install.ps1" 1>&2
exit /b 127
:run
"%bun%" "%root%\packages\cli\src\main.ts" %*
exit /b %errorlevel%
