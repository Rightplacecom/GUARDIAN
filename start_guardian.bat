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

set "GUARDIAN_EXTENSION_ID="
set /p "GUARDIAN_EXTENSION_ID=Enter GUARDIAN extension ID (optional, from chrome://extensions): "

echo Starting GUARDIAN on 127.0.0.1:8765...
".venv\Scripts\python.exe" -m backend.guardian_api
