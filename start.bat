@echo off
cd /d "%~dp0"
echo Starting WhatsApp Auto Message Backend ^& Frontend...
start "WA Backend (Port 4000)" cmd /k "cd /d ""%~dp0"" && npm start --prefix backend"
start "WA Frontend (Port 3000)" cmd /k "cd /d ""%~dp0"" && npm start --prefix frontend"
echo Dashboard will be available at http://localhost:3000
timeout /t 3 /nobreak >nul
start "" http://localhost:3000
