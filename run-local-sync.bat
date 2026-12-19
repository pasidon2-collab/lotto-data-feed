@echo off
chcp 65001 >nul
echo [로또 정적 JSON 피드 수동/로컬 동기화 실행]
cd /d "%~dp0"
node .\scripts\sync-lotto.mjs
echo.
echo 동기화 작업이 완료되었습니다. (data\ 폴더 확인)
pause
