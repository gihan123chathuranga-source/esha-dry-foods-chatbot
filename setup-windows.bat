@echo off
echo ============================================
echo  WhatsApp Auto Message System - Windows Setup
echo ============================================
echo.
if not exist "backend\.env" copy "backend\.env.example" "backend\.env"
if not exist "frontend\.env.local" copy "frontend\.env.local.example" "frontend\.env.local"

echo Installing backend dependencies...
call npm install --prefix backend
if %errorlevel% neq 0 (
  echo Backend install failed!
  pause
  exit /b 1
)

echo Installing frontend dependencies...
call npm install --prefix frontend
if %errorlevel% neq 0 (
  echo Frontend install failed!
  pause
  exit /b 1
)

echo Building Next.js production bundle...
call npm run build --prefix frontend
if %errorlevel% neq 0 (
  echo Frontend build failed!
  pause
  exit /b 1
)

echo.
echo Setup complete! Run start.bat or start.ps1 to launch the system.
pause
