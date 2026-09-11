@echo off
cd /d "%~dp0"
docker compose -f docker-compose.phoenix.yml up -d
if errorlevel 1 pause
