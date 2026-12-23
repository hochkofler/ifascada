# Finding: `lcc01` — básculas quedan "conectadas" pero mudas (sin telemetría, sin errores visibles)

**Status:** Open — fix de causa raíz probable aplicado 2026-08-20, pendiente confirmar que detiene la recurrencia.
**Affects:** edge `lcc01` (host `192.168.103.154`), las 4 conexiones (`CC-IN-BALA11-21`/COM3, `CC-IN-BALA12-21`/COM4, `CC-IN-BALA13-21`/COM5, `CC-IN-BALA18-25`/COM6) en distintos momentos.
**Discovered:** 2026-08-19, durante triage de "edges conectados pero sin guardar datos" en `lcc01`. Recurrió 2026-08-20 en `BALA13-21` sin ningún cambio de hardware/cableado, lo que llevó a encontrar la causa raíz probable (ver abajo).

## Resumen

El 2026-08-19 se reportó que `lcc01` mostraba sus 4 conexiones como "conectadas" (`conn/state` y `health/runtime` sanos) pero central no ingería telemetría real (`telemetry/tag/*`) de ninguna de las 4 básculas. Tras dos rondas de troubleshooting:

- **`CC-IN-BALA12-21` (COM4) y `CC-IN-BALA18-25` (COM6)** se recuperaron ciclando el adaptador CH340 a nivel PnP (`Disable-PnpDevice`/`Enable-PnpDevice`) + reinicio del proceso `edge-agent`. Confirmado con telemetría fresca en `tag_current_state` minutos después.
- **`CC-IN-BALA11-21` (COM3) y `CC-IN-BALA13-21` (COM5)** siguieron sin producir ningún dato nuevo durante 15-21+ horas, incluso después de ciclar el driver CH340 de esos puertos específicamente, reiniciar `edge-agent` dos veces, y confirmar en planta que ambas básculas estaban encendidas y mostrando peso en su propia pantalla.
- **2026-08-20, ~07:00 UTC (mañana siguiente):** el mismo patrón reapareció en `BALA13-21` (16h39min sin dato), esta vez sin que nada del PC/cableado hubiera cambiado — lo que llevó a la investigación de causa raíz de la sección siguiente.

`edge.err.log` no muestra ningún error durante los episodios silenciosos — los puertos abren limpio (`serial-ascii connected on COMx`), pero no producen ninguna línea parseable. Cuando SÍ hay un error explícito, es típicamente `serial read failed: Acceso denegado (os error 5)` o `failed opening serial port`, coincidiendo con reconexiones (automáticas o forzadas por PnP cycle/replug físico).

## Lo ya descartado (con evidencia)

| Hipótesis | Evidencia que la descarta |
|---|---|
| Sesión MQTT muerta (central-side, ver `docs/finding-mqtt-client-stale-session-detection.md`) | `central-server` ingiere `health/runtime` de `lcc01` cada 30s sin interrupción; la sesión extremo-a-extremo está viva. |
| Config/parser incorrecto | `transport` de las 4 conexiones usa terminador/regex consistentes con lo que sí funciona en otras; no hay diferencia de config entre las que fallan y las que no. |
| Báscula apagada / sin peso | Confirmado en planta: encendidas, muestran peso en pantalla propia. |
| Estado del driver CH340 (ciclo PnP por software, aislado) | Ciclado varias veces sin cambio consistente en el resultado — a veces "arregla" temporalmente, a veces no, y reaparece al día siguiente sin motivo aparente. |
| Datos corruptos/garbled silenciosamente descartados | El código (`crates/infrastructure/src/drivers/serial_ascii.rs`) loguea explícitamente `serial frame is not valid utf8` y `failed to parse scale line` cuando llega una línea completa pero inválida. Ninguno de los dos apareció durante los episodios silenciosos — la evidencia apunta a que **no llegó ningún byte** al puerto, no a que llegara basura. |
| Error de hardware/USB reportado por Windows (Event Viewer, PnP/reset) | No hay resets/desconexiones/sobrecorriente reportados durante los episodios — el ciclo PnP siempre completa con estado 0 (éxito). |

## Causa raíz probable de la recurrencia diaria (2026-08-20)

El patrón "conectado pero mudo" reapareciendo cada mañana tras un periodo de inactividad, **sin cambio de hardware**, llevó a revisar la gestión de energía de Windows en el host de `lcc01`. Se encontró:

1. El plan de energía activo (`Equilibrado`) tenía **"Configuración de suspensión selectiva de USB" = Habilitado** (AC y batería).
2. El **hub USB raíz (USB 3.0)** del que cuelgan los 4 adaptadores CH340 tenía marcado **"Permitir que el equipo apague este dispositivo para ahorrar energía"** (`Get-CimInstance -Namespace root\wmi -ClassName MSPower_DeviceEnable` → `Enable = True`).

Los propios chips CH340 no exponen su propia entrada de power management — heredan el estado de suspensión del puerto/hub del que cuelgan. Esto explica el patrón exacto reportado: tras un periodo sin actividad (noche/turno sin pesar nada), Windows suspende el hub para ahorrar energía; al reanudar, el hub vuelve a mostrarse `OK` en Device Manager, pero los CH340 detrás de él no siempre retoman el relay de bytes correctamente — quedando en el estado "conectado pero mudo" documentado arriba, sin que nada en el PC haya cambiado realmente (el cambio es de *estado de energía*, no de configuración/hardware).

**Fix aplicado (config de Windows, no código):**
```powershell
# Deshabilitar suspensión selectiva de USB en el plan de energía activo
powercfg /setacvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0
powercfg /setdcvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0
powercfg /setactive SCHEME_CURRENT

# Deshabilitar "allow the computer to turn off this device" en el hub USB raíz
$hub = Get-CimInstance -Namespace root\wmi -ClassName MSPower_DeviceEnable | Where-Object { $_.InstanceName -like "*ROOT_HUB*" }
$hub | Set-CimInstance -Property @{Enable = $false}
```
Aplicado en `.154` el 2026-08-20 ~12:15 UTC. Verificado: plan de energía en `0x00000000` (Deshabilitado) para AC/DC, hub raíz en `Enable=False`.

**Pendiente de confirmar:** si esto detiene la recurrencia diaria — requiere observar la mañana siguiente (o varias) sin necesidad de ciclar los CH340 manualmente. Si el patrón vuelve a aparecer a pesar de este cambio, revisar si hay más hubs intermedios entre el root hub y los adaptadores con power management propio (solo se encontró/corrigió uno en esta pasada).

## Fix relacionado aplicado (2026-08-19): bug de observabilidad

Durante el triage se encontró y corrigió un bug de observabilidad relacionado (no la causa raíz física, pero explica por qué tomó tanto tiempo detectar el episodio del 19): `evaluate_tag_connection_status` (`crates/domain/src/tag/status.rs`) reportaba `Connected` indefinidamente para cualquier tag sin `expected_interval_ms` — exactamente el caso de estos 4 tags de báscula (`on_message`, sin intervalo fijo configurable). Ver `docs/scada-connection-state-policy.md` (gap #1, ahora resuelto en la rama `fix/tag-status-default-staleness`, **aún no desplegado en `.154`**) para el detalle. Con esto desplegado, un futuro silencio de horas debería reflejarse como `stale`/`disconnected` en `tag_status` en minutos, en vez de pasar inadvertido.

## Catálogo de pruebas pendientes (si el fix de power management no es suficiente)

1. **Intercambio físico cable↔puerto**: mover el cable de la báscula que falla al puerto USB de una que funciona y viceversa. Si el fallo se queda en el puerto → hub/puerto USB. Si se va con el cable → adaptador o cable RS232.
2. **Desconexión física real** (unplug/replug a mano) del adaptador afectado — ya usado con éxito en `BALA18-25` el 2026-08-19 tarde.
3. **Revisión de cableado RS232** (DB9 firme en ambos extremos; probar con cable de repuesto conocido-bueno).
4. **Captura cruda del puerto** (requiere detener `ifascada-edge` un momento):
   ```powershell
   Stop-ScheduledTask -TaskName 'ifascada-edge'
   Get-Process edge-agent -ErrorAction SilentlyContinue | Stop-Process -Force
   $p = New-Object System.IO.Ports.SerialPort COM3,9600,None,8,One
   $p.ReadTimeout = 20000; $p.Open()
   $p.ReadExisting()   # repetir ~20s mientras se manda un peso
   $p.Close()
   Start-ScheduledTask -TaskName 'ifascada-edge'
   ```
5. **Otros hubs con power management propio** entre el root hub y los CH340 (ver sección de causa raíz arriba).

## Cómo verificar tú mismo si un edge está guardando datos de verdad

Ver `docs/runbook-core-operations.md` §2, puntos 5 y 6 (query de `age` en `tag_current_state` + eventos recientes en `operational_events`) — el estado "conectado" en `device_current_state`/`connection_current_state` **no** prueba que haya dato reciente.

## Recurrencia 2026-08-21 y causa raíz nueva: suspensión diaria del sistema (no solo inactividad USB)

**Síntoma:** al llegar el 2026-08-21, las 4 básculas de `lcc01` (`.154`) llevaban sin dato fresco desde el día anterior por la tarde (última muestra entre 2026-08-20 16:31 y 19:34, según báscula — 16.5 a 19.6 horas de antigüedad). Tarea/proceso `ifascada-edge` en estado sano ("Running", puertos CH340 `OK`, sin errores en `edge.err.log`), fix de power management USB del 2026-08-20 seguía aplicado correctamente (suspensión selectiva deshabilitada, `AllowPowerOff=False` en el hub raíz) — es decir, el patrón "conectado pero mudo" de siempre, con la causa raíz previamente documentada descartada.

**Importante — este silencio específico NO se originó en un ciclo de sleep/resume:** comparando contra el histórico de `telemetry_samples`, el silencio comenzó el 2026-08-20 **por la tarde** (16:31–19:34, probablemente fin de turno) y simplemente nunca se auto-recuperó durante la noche. Los días 18, 19 y 20 de agosto el ciclo de sleep/resume matutino (ver abajo) **no dejó las básculas mudas** — llegó dato fresco con normalidad minutos/horas después de cada reanudación, sin intervención. El sleep diario y el silencio de básculas son, en este episodio, dos fenómenos correlacionados en el tiempo pero no la misma causa directa.

**Descubrimiento nuevo: la máquina no arranca (cold boot) — se suspende y reanuda todos los días.** `LastBootUpTime` de Windows en `.154` es 2026-08-17 07:59 (el único arranque real registrado). Cada mañana desde entonces el sistema se suspende (~07:48–07:59) y se reanuda ~15 minutos después (patrón idéntico los días 17,18,19,21 de agosto). Esto explica por qué "reiniciar la máquina" del operador en realidad nunca dispara el trigger `AtStartup` de la tarea programada `ifascada-edge` — el proceso simplemente sobrevive cada ciclo de suspensión sin relanzarse (confirmado: el wrapper no se relanzó desde el 2026-08-20 08:07:47 hasta el reinicio manual del 08-21).

**Secuencia exacta de la suspensión de hoy, correlacionada al segundo vía logs de RustDesk + Security event log:**
```
07:48:26–30  RustDesk relanza su componente "--server" 3 veces en ~4s
07:48:30.591 RustDesk registra "session changed from 3 to 4" (cambio de sesión de escritorio de Windows)
07:48:30     Windows cierra la sesión interactiva de la cuenta IFA (evento 4647, logoff explícito)
07:48:31     El sistema entra en suspensión (Kernel-Power ID 42, Reason=4 "Application API")
```
No hubo ninguna conexión RustDesk real en esa ventana (sin líneas `create_relay requested`/`Connection opened` en los logs de esa mañana) — confirmado también por el equipo, nadie se conectó a esa hora. El relanzamiento de RustDesk fue una reacción normal al cambio de sesión, no la causa. Descartado como causa: temporizador de energía estándar (`STANDBYIDLE` en AC ya estaba en `0x00000000`=nunca antes de este episodio), tareas programadas con horario de energía, software de gestión de energía de fabricante, `XblGameSaveTask` (deshabilitada), auto-logon de Windows (no configurado). También descartado: AnyDesk (la otra herramienta de acceso remoto instalada en el host) — `connection_trace.txt` no registra ninguna conexión entrante el 2026-08-21, y `ad_svc.trace` no muestra nada relevante en la ventana 07:00–09:00 salvo errores rutinarios de DNS; el único rastro (el proceso cliente GUI relanzándose a las 08:03:14) es consecuencia del cambio de sesión, no su causa — el servicio de fondo (`gsvc`) ni se reinició. También descartado: el "restart edge" del frontend/config-apply — revisado en `crates/edge-agent/src/mqtt_bridge.rs`/`main.rs`, ese mecanismo solo termina el proceso `edge-agent.exe` (Session 0, cuenta SYSTEM) para que el wrapper `run-edge.ps1` lo relance 5s después; no toca sesiones de escritorio ni energía. Sin resolver: qué cerró la sesión interactiva de `IFA` a esa hora — candidatos no descartados: acceso físico a la máquina, una política de dominio/GPO (pendiente confirmar si `.154` está unida a un AD), o una tercera herramienta de acceso remoto no identificada.

**Fix aplicado 2026-08-21 (config de Windows, en `.154`):**
```powershell
powercfg /change standby-timeout-ac 0
powercfg /change standby-timeout-dc 0
```
Verificado: `STANDBYIDLE` en `0x00000000` (nunca) para AC y DC. El GUID oculto de "suspensión sin atender" (`7bc4a2f9-d8fc-4469-b07b-33eb785aaca0`, el que en versiones más nuevas de Windows gobierna específicamente la pantalla de login sin sesión) no existe en este Windows 10 build 19045 — en esta versión, `STANDBYIDLE` es el único control de inactividad y debería cubrir también ese caso. Reserva: el evento de suspensión tenía `Reason=4` ("Application API"), que cubre tanto "temporizador de inactividad expiró" como "una app llamó a suspender explícitamente" — si fuera lo segundo, este cambio no lo bloquearía. Pendiente confirmar la mañana del 2026-08-22 si el patrón de suspensión diaria se detuvo.

**Acceso para diagnóstico/reinicio remoto:** desde entonces se usa `ssh ifa@192.168.103.154` (sin WinRM disponible) para copiar y ejecutar `scripts/edge-diagnose-and-restart.ps1` directamente en el host — ver ese script y `docs/runbook-core-operations.md` §1.1.
