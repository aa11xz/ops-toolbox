@echo off
setlocal
cd /d "%~dp0\..\.."

python -m pipelines.tracking_number
echo.
pause
endlocal
