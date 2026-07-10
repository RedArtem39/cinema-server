@echo off
echo Starting Cinema Server...
echo.

:: Start Backend
start cmd /k "cd backend && node server.js"

:: Start Frontend
start cmd /k "cd frontend && npm run dev"

echo Done! The backend is running on port 5000 and the frontend is running on Vite.
echo Close this window if you want, the servers are running in separate consoles.
pause
