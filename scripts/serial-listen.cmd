@echo off
rem Doble clic: menu para elegir puerto COM y modo (9600 8N1 / otra config / scan).
rem Desde consola se pueden pasar parametros, por ejemplo:
rem   serial-listen.cmd -Scan
rem   serial-listen.cmd -Port COM3 -Baud 2400
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serial-listen.ps1" %*
pause
