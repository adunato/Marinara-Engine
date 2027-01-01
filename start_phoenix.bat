@echo off
cd /d "%~dp0"
docker compose -f docker-compose.phoenix.yml up -d --no-recreate
if errorlevel 1 pause
