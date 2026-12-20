@echo off
node.exe "%~dp0..\workflow.mjs" %*
exit /b %errorlevel%
