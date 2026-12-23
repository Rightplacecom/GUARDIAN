@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
  echo Python environment not found.
  echo Create it with: py -3 -m venv .venv
  echo Then install dependencies with:
  echo .venv\Scripts\python.exe -m pip install -r backend\requirements.txt
  exit /b 1
)

set /p GUARDIAN_EXTENSION_ID=Enter the GUARDIAN ID from chrome://extensions: 
if not defined GUARDIAN_EXTENSION_ID (
  echo Extension ID is required to restrict API access.
  exit /b 1
)

echo Starting GUARDIAN on 127.0.0.1:8765...
".venv\Scripts\python.exe" -m backend.guardian_api
