# Guía rápida: reiniciar el edge y los USB de `lcc01` (`.154`)

## Cuándo usar esto

- Las básculas de `lcc01` muestran "conectado" pero no llega dato nuevo (peso) desde hace más de lo normal.
- Acabas de encender o reanudar la máquina `.154` y las básculas no están leyendo.
- Contexto completo del porqué pasa esto: `docs/finding-lcc01-bala11-13-silent-serial.md`.

## 1. Conectarte a la máquina

Desde cualquier equipo con cliente SSH (PowerShell o Git Bash):
```powershell
ssh ifa@192.168.103.154
```
Si tienes acceso directo por RDP o consola física a `.154`, no necesitas SSH — abre PowerShell ahí directamente.

## 2. Diagnóstico (siempre primero — no toca nada)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\ifascada\edge\edge-diagnose-and-restart.ps1 -EdgeCode lcc01 -DiagnoseOnly
```

Te muestra: estado de la tarea/proceso, estado de los 4 puertos COM (CH340), gestión de energía USB, errores recientes en `edge.err.log`, y frescura real de dato por tag (columna `AgeMins` / `Suspect`). Revísalo antes de reiniciar — si ya está sano, no hace falta tocar nada.

## 3. Reinicio completo (proceso + ciclo de los adaptadores USB)

Solo si el diagnóstico confirma que hace falta:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\ifascada\edge\edge-diagnose-and-restart.ps1 -EdgeCode lcc01
```

Esto, en orden:
1. Detiene la tarea programada y mata el proceso `edge-agent` (libera los puertos).
2. Cicla (Disable/Enable-PnpDevice) los 4 adaptadores CH340 (COM3/4/5/6).
3. Reinicia la tarea.
4. Re-verifica automáticamente al final (estado de tarea/proceso, últimas líneas de `edge.out.log`, errores nuevos).

## 4. Variantes útiles

| Necesitas | Comando |
|---|---|
| Reiniciar el proceso sin tocar los adaptadores USB (si ya sabes que el driver no es el problema) | agrega `-SkipPortCycle` |
| Diagnosticar otro edge (no `lcc01`) | cambia `-EdgeCode <codigo>` |
| Ajustar el umbral de "dato viejo" del reporte (default 15 min) | agrega `-StaleWarnMinutes 30` |

## 5. Después de reiniciar: confirmar que de verdad funcionó

"Conectado" no prueba que haya dato fresco. Espera unos minutos (o pide que alguien en planta ponga peso en una báscula) y vuelve a correr el diagnóstico:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\ifascada\edge\edge-diagnose-and-restart.ps1 -EdgeCode lcc01 -DiagnoseOnly
```
Si `AgeMins` bajó a algo razonable en las 4 básculas, quedó resuelto. Si 1 o 2 siguen sin dato fresco tras el ciclo de puertos, ver el "Catálogo de pruebas pendientes" en `docs/finding-lcc01-bala11-13-silent-serial.md` (intercambio físico de cable, desconexión física real, captura cruda del puerto).

## Nota

El script vive en el repo en `scripts/edge-diagnose-and-restart.ps1` y ya está copiado en `.154` en `C:\ProgramData\ifascada\edge\edge-diagnose-and-restart.ps1`. Si esa copia se pierde (reinstalación del edge, limpieza de la carpeta), cópialo de nuevo desde el repo:
```powershell
scp scripts/edge-diagnose-and-restart.ps1 ifa@192.168.103.154:C:/ProgramData/ifascada/edge/edge-diagnose-and-restart.ps1
```
