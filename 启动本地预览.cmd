@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "YUQIAO_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if exist "%YUQIAO_NODE%" goto start
set "YUQIAO_NODE=node"
:start
echo 服务启动后，请在浏览器打开 http://127.0.0.1:4207 。
echo 配置实时服务请参考本目录中的使用说明。
"%YUQIAO_NODE%" --env-file-if-exists=.env.local server.mjs
pause
