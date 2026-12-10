@echo off
title Pío Rico - Sistema de Recursos Humanos y Planillas
echo =======================================================
echo   Iniciando Pío Rico RRHH (Backend + Frontend)
echo =======================================================
echo.
echo 1. Levantando Backend en puerto 3001...
start "Backend - Pío Rico API (Puerto 3001)" cmd /k "cd /d %~dp0backend && npm run start:dev"

echo 2. Levantando Frontend en puerto 4201...
start "Frontend - Pío Rico Web (Puerto 4201)" cmd /k "cd /d %~dp0frontend && npm start"

echo.
echo =======================================================
echo  Servidores iniciados en ventanas independientes:
echo  - Frontend: http://localhost:4201
echo  - Backend:  http://localhost:3001
echo =======================================================
pause
