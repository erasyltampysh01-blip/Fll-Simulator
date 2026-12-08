@echo off
chcp 65001 >nul
title Симулятор FLL
cd /d "%~dp0"

if not exist "node_modules" (
  echo Устанавливаю зависимости, это займёт пару минут...
  call npm install
  if errorlevel 1 (
    echo Не удалось установить зависимости. Проверьте, что установлен Node.js.
    pause
    exit /b 1
  )
)

echo Запускаю симулятор на http://localhost:5174 ...
echo Чтобы остановить, закройте это окно.
start "" "http://localhost:5174"
call npm run dev -- --port 5174 --strictPort --bypass-lock
pause
