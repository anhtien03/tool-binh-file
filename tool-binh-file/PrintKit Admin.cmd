@echo off
cd /d "%~dp0"
title PrintKit Admin
node licensing/admin.mjs
if errorlevel 1 pause