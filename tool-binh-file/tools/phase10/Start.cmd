@echo off
cd /d "%~dp0..\.."
node tools/phase10/run.mjs --open
if errorlevel 1 pause
