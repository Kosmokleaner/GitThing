@echo off
rem Windows launcher: double-click this file, or run "GitThing.cmd [repository]".
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo GitThing needs Node.js 18 or newer. Get it from https://nodejs.org/
  pause
  exit /b 1
)
where git >nul 2>nul
if errorlevel 1 (
  echo GitThing needs git. Get it from https://git-scm.com/downloads
  pause
  exit /b 1
)
node "%~dp0bin\gitthing.js" %*
