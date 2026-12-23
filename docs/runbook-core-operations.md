# Runbook: Core Operations (Failure, Replay, Recovery)

## 1. Objective
Standardize minimum operator/developer actions for incident triage and recovery in core SCADA flows.

## 1.1 One-shot edge diagnose/restart script
`scripts/edge-diagnose-and-restart.ps1` runs directly on an edge host (no SSH/base64 needed) and consolidates the manual steps used throughout the `lcc01` incident (2026-08-19/20):
- Diagnosis only: task/process state, COM port status, USB power-management report (selective suspend + root hub `AllowPowerOff` — see gap in `docs/finding-lcc01-bala11-13-silent-serial.md`), recent errors, and per-tag data freshness (flags tags older than `-StaleWarnMinutes`, default 15).
- Full run (no `-DiagnoseOnly`): stops the task/process, cycles the matching PnP adapters (`-PortsAdapterFilter`, default `*CH340*`), restarts the task, and re-verifies.
```powershell
# Solo diagnostico
.\scripts\edge-diagnose-and-restart.ps1 -EdgeCode lcc01 -DiagnoseOnly

# Diagnostico + reinicio completo (proceso + ciclo de puertos)
.\scripts\edge-diagnose-and-restart.ps1 -EdgeCode lcc01
```

## 2. Quick Health Checklist
1. Central API:
```powershell
Invoke-RestMethod "http://127.0.0.1:8088/health/live"
```
2. MQTT reachability:
```powershell
Test-NetConnection 127.0.0.1 -Port 51883
```
3. Edge heartbeat visible in central:
```sql
SELECT e.edge_code, ecs.status, ecs.last_seen_at
FROM edge_current_state ecs
JOIN edges e ON e.id = ecs.edge_id
ORDER BY ecs.last_seen_at DESC;
```
4. Device lamps source:
```sql
SELECT d.device_code, dcs.state, dcs.reason, dcs.last_seen_at
FROM device_current_state dcs
JOIN devices d ON d.id = dcs.device_id
ORDER BY dcs.last_seen_at DESC;
```
5. **Tag data freshness (the check that actually matters — "connected" in 3/4 does NOT prove this):**
```sql
SELECT e.edge_code, d.device_code, t.tag_code, tcs.value_json, tcs.ts,
       now() - tcs.ts AS age
FROM tag_current_state tcs
JOIN tags t ON t.id = tcs.tag_id
JOIN devices d ON d.id = t.device_id
JOIN connections c ON c.id = d.connection_id
JOIN edges e ON e.id = c.edge_id
WHERE e.edge_code = '<edge_code>'
ORDER BY t.tag_code;
```
   Read `age`, not `dcs.state`/`ccs.state` — as of 2026-08-19, `tag_current_state` has no consumer-facing staleness threshold deployed yet (fix pending in branch `fix/tag-status-default-staleness`, not yet released), so a tag can show hours of `age` while everything upstream still reports `connected`. Compare `age` against what's normal for that tag (an `on_message` scale tag has no fixed interval — judge against its own recent history, e.g. via `operational_events`, not a fixed number).
6. **Recent activity/errors for one connection** (cross-checks 5 above — an old `age` with no recent errors here is the "silent CH340" pattern from `docs/finding-lcc01-bala11-13-silent-serial.md`):
```sql
SELECT ts, severity, event_type, message
FROM operational_events
WHERE edge_code = '<edge_code>' AND (connection_id = '<connection_code>' OR device_code = '<connection_code>')
ORDER BY ts DESC LIMIT 30;
```

## 3. Failure Scenarios
### 3.1 Broker down
1. Expect edge and central to log MQTT reconnect/errors.
2. Edge keeps polling runtime; outbound messages go to SQLite outbox.
3. Recovery:
   1. Restore broker.
   2. Confirm outbox flush via edge logs and central ingest.

### 3.2 Central DB unavailable
1. Central ingest logs DB errors and must not acknowledge failed ingest path.
2. MQTT broker retains unacked QoS1 flow for re-delivery when consumer recovers.
3. Recovery:
   1. Restore DB.
   2. Restart central consumer.
   3. Validate ingest resume from `telemetry_ingest_events` and `telemetry_samples`.

### 3.3 Edge remote config unavailable
1. Edge attempts `/api/edge/config/check`.
2. On failure, edge starts from verified local signed cache.
3. Recovery:
   1. Restore central API.
   2. Verify new hash check/apply cycle.

### 3.4 Edge shows "connected" but central ingests no new data for it
Symptom: the edge's own log is healthy (`mqtt publish ok topic='.../conn/state'`, `.../health/runtime`, no reconnect errors), and other edges are being ingested fine, but `docker logs ifascada-central-server | Select-String <edge_code>` returns nothing for this one specific edge.

Root cause: `central-server`'s own MQTT consumer client (`central-server-01`) uses a **persistent session** (`clean_session=false`). If the broker (mosquitto) got restarted one or more times while `central-server` itself kept running, that persistent session can desync — it still reports the correct wildcard subscription (`scada/+/edge/+/#`) at boot, but stops actually receiving messages from edges that (re)connected after the broker instability. This is not something the edge or the broker restart fixes on their own; only central's own session needs refreshing.

Recovery:
1. `docker restart ifascada-central-server` (only this container — not mosquitto, not the full stack).
2. Confirm: `docker logs ifascada-central-server --tail 100 | Select-String '<edge_code>'` should show fresh `ingest parsed topic=...` lines within seconds.

**Rule of thumb:** if mosquitto was restarted for any reason (intentionally or not) while `central-server` kept running, restart `central-server` once afterward too, even if nothing looks obviously broken yet.

**Related, edge side:** the same class of problem — a session the broker considers dead that the client still believes is alive — was independently confirmed on an edge during the 2026-08-18 incident, and went undetected for 1h13m with a fully "healthy-looking" edge log the whole time. See `docs/finding-mqtt-client-stale-session-detection.md` for the full evidence and proposed engineering fix (this is a code-level gap, not something a runbook step can fully close — a manual process restart is today's only recovery on either side).

### 3.5 Edge connects and opens the serial port, but reads zero/garbled bytes
Symptom: `serial-ascii connected on COMx (baud=..., ...)` appears in the edge log, but there are no further lines for that connection — no `failed to parse scale line` warnings either (there is nothing to fail to parse), and no `telemetry/tag/<tag_id>` publish ever appears even after a real weight change on the scale. A raw listen on the port (see snippet below) shows 0 bytes, or an occasional short burst of unreadable garbage.

Common cause: generic USB-to-serial adapters (e.g. CH340) getting into a bad state — typically after physical cable/USB handling while wiring a new device, host reboots, or many rapid open/close cycles during diagnostics on the same port.

Raw port check (stop the edge first, it holds the port open):
```powershell
Stop-ScheduledTask -TaskName 'ifascada-edge'
Get-Process edge-agent -ErrorAction SilentlyContinue | Stop-Process -Force
$p = New-Object System.IO.Ports.SerialPort COM5,9600,None,8,One
$p.ReadTimeout = 20000; $p.Open()
$p.ReadExisting()   # run repeatedly for ~20s while triggering a weight change
$p.Close()
```

Fix (no physical access to the machine required — a PnP-level "unplug/replug"):
```powershell
Get-PnpDevice -Class Ports | Where-Object FriendlyName -like '*CH340*' | ForEach-Object {
    Disable-PnpDevice -InstanceId $_.InstanceId -Confirm:$false
    Start-Sleep -Seconds 2
    Enable-PnpDevice -InstanceId $_.InstanceId -Confirm:$false
}
Stop-ScheduledTask -TaskName 'ifascada-edge'
Get-Process edge-agent -ErrorAction SilentlyContinue | Stop-Process -Force
Start-ScheduledTask -TaskName 'ifascada-edge'
```
Verify by triggering a real weight change and confirming `mqtt publish ok topic='.../telemetry/tag/<tag_id>'` appears in the edge log — `conn/state`/`health/runtime` alone are not proof the device itself is producing data.

## 4. Replay and Recovery Checks
1. Config apply lifecycle e2e:
```powershell
powershell -ExecutionPolicy Bypass -File scripts/e2e-config-apply-restart.ps1
```
2. Central ingestion e2e:
```powershell
powershell -ExecutionPolicy Bypass -File scripts/e2e-central-ingestion.ps1 -PgDsn "$env:CENTRAL_PG_DSN"
```
3. Baseline contracts:
```powershell
powershell -ExecutionPolicy Bypass -File scripts/baseline-contracts.ps1 -ForceStopRunning
```

## 5. Evidence to Collect During Incident
1. `data/dev-run-all` logs (central, edge, web).
2. Last 200 lines from central and edge process logs.
3. SQL snapshots:
   - `edge_current_state`
   - `connection_current_state`
   - `device_current_state`
   - `tag_current_state`
   - `operational_events` (last 500 rows)
4. Active `.env` files used to start each process.

## 6. Adding a New Edge or Device — Do's and Don'ts

**Context:** on 2026-08-18, adding a single new `SerialAscii` scale (`lcc01` / COM6) turned into a multi-hour, plant-wide "edges won't connect" incident. None of it was a code bug — see the timeline below. This section exists so it does not happen again.

**DO:**
0. Prefer the web panel (section 7). On an edge managed from the panel, SQL changes stay pending until someone publishes them there.
1. Add the new connection/device/tags purely via SQL (see `crates/central-server/migrations/`) plus a signed runtime config update. `SerialAscii` needs no new Rust code and no container restart — it is fully config-driven.
2. Before assuming anything is broken, confirm the edge actually pulled the new config: `POST /api/edge/config/check` for that `edge_id` should return `"accepted":true`, and `"config_changed":true` if it hasn't applied it yet.
3. If mosquitto had to be restarted for any reason, restart `central-server` once afterward too (see 3.4) — don't wait for a symptom to show up first.
4. When "connected" but "no data": rule out (in order) — (a) device only reports on-change, not continuously; (b) USB-serial adapter flakiness (3.5); (c) central's stale MQTT session (3.4) — before touching parser/regex config.

**DON'T:**
1. Don't restart the whole Docker stack (`docker compose restart`/`up`) to "make sure" a new device shows up. Every restart drops *every* edge's live MQTT session plant-wide, and if repeated faster than edges can stabilize, it looks exactly like "nothing connects" incident-wide.
2. Don't leave a test/demo edge-agent instance running with the same `edge_id`/`MQTT_CLIENT_ID` as a real plant edge — even on the central host itself. (Known cleanup item: the central host currently runs its own `ifascada-edge` scheduled task locally, cycling through test identities such as `edge-com-01`/`edge-scale-com3-test`. It did not cause the 2026-08-18 incident, but is a standing risk and should be disabled when not actively needed for testing.)
3. Don't conclude "software is broken" from a UI status light alone — connection state (green/red) and actual tag telemetry are ingested and can fail independently (3.4).

**2026-08-18 incident timeline, for reference** (cross-checked to the second between the edge host and the central host — see `docs/finding-mqtt-client-stale-session-detection.md` for the full evidence table):
1. Mosquitto was restarted manually 4 times between 11:47 and 12:32 UTC while wiring the new scale. Each restart drops every edge's live MQTT session plant-wide.
2. After the first restart, the edge (`lcc01`) reconnected at 11:47:15 UTC but was kicked by the broker 16s later (11:47:31, missed keepalive) — and then **silently believed it stayed connected for the next 1h13m** (kept logging `mqtt publish ok` with no reconnect error), while mosquitto shows zero trace of it until 13:00:40 UTC. This is a client-side bug, not just restart churn (3.4/finding doc) — the 3 subsequent mosquitto restarts (12:07, 12:14, 12:32) happened entirely inside this undetected gap.
3. What actually ended the gap was an unrelated manual restart of the edge-agent process at 13:00:36 UTC (done for other troubleshooting reasons) — not any self-healing.
4. Separately, `central-server`'s own persistent MQTT session had desynced from the same round of broker restarts and stopped ingesting `lcc01`'s messages despite a healthy wildcard subscription — fixed by `docker restart ifascada-central-server` (3.4).
5. Separately again, the 4 USB-serial (CH340) adapters on the edge host had gotten into a bad state from the same physical/USB disruption while wiring the new scale — ports opened but produced no readable data (3.5) until each was cycled at the PnP level.
6. Total distinct root causes: 3 (broker restart churn during setup, an undetected dead MQTT session on both edge and central requiring manual restarts, and flaky USB-serial adapters) — none of them a config or parser bug. The one item that *is* a code-level gap (item 2) is tracked separately in `docs/finding-mqtt-client-stale-session-detection.md`.

## 7. Configuración desde el panel

Cómo funcionan el borrador, las versiones, los estados y la clave: `docs/edge-signed-runtime-config.md`.

### 7.1 Orden de despliegue

1. **Migración** `crates/central-server/migrations/0024_config_publishing.sql` en la base. Se puede repetir sin daño. Aplíquela a mano **antes de subir el tag** `central-v*`: el despliegue por tag (`.github/workflows/central-server.yml`) y `scripts/deploy-central.ps1 -SkipSeed` no aplican migraciones.
2. **Clave** `CENTRAL_CONFIG_EDIT_KEY` en el host del central. El despliegue por tag solo cambia la imagen: agregue la clave al `.env` y, en el `docker-compose` de ese host, la línea `CENTRAL_CONFIG_EDIT_KEY: ${CENTRAL_CONFIG_EDIT_KEY:-}` en `environment` de `central-server`. Sin ella el panel queda de solo lectura.
3. **Central**.
4. **Web**.
5. **Agentes**, de a uno. Un agente anterior sigue funcionando, pero no informa qué drivers tiene: al publicar un driver nuevo para ese edge, el panel pide confirmar que lo tiene.

### 7.2 Volver a un central anterior

**No lo haga si algo debe seguir apagado.** Un central anterior no conoce las versiones publicadas ni lo desactivado, y entrega el catálogo en vivo. En los edges administrados:

- **Lo desactivado vuelve, aunque ya se haya publicado así.** Las conexiones y los equipos desactivados se activan de nuevo, y los tags desactivados se envían otra vez.
- **Los cambios sin aplicar también se envían.**
- **Un edge sin conexiones recibe el archivo de ejemplo** (`CENTRAL_EDGE_RUNTIME_CONFIG_PATH`) en vez de una configuración vacía.
- **El efecto puede verse días después.** Los agentes descargan el cambio en su control periódico y lo cargan en el siguiente reinicio, sea cual sea el motivo. Que todo siga igual tras volver atrás no prueba nada.

Antes de volver atrás:

1. Liste lo que se reactivaría y los edges sin conexiones:

```sql
WITH administrados AS (
  SELECT id, edge_code FROM edges e
  WHERE EXISTS (SELECT 1 FROM edge_config_versions v WHERE v.edge_id = e.id)
)
SELECT a.edge_code, 'conexión' AS tipo, c.connection_code AS codigo, c.name AS nombre
FROM administrados a JOIN connections c ON c.edge_id = a.id
WHERE NOT c.enabled
UNION ALL
SELECT a.edge_code, 'equipo', d.device_code, d.name
FROM administrados a JOIN connections c ON c.edge_id = a.id
JOIN devices d ON d.connection_id = c.id
WHERE NOT d.enabled
UNION ALL
SELECT a.edge_code, 'tag', t.tag_code, t.name
FROM administrados a JOIN connections c ON c.edge_id = a.id
JOIN devices d ON d.connection_id = c.id
JOIN tags t ON t.device_id = d.id
WHERE t.metadata_json->'enabled' = 'false'::jsonb
UNION ALL
SELECT a.edge_code, 'edge sin conexiones', a.edge_code, NULL
FROM administrados a
WHERE NOT EXISTS (SELECT 1 FROM connections c WHERE c.edge_id = a.id)
ORDER BY 1, 2, 3;
```

2. Si algo de la lista debe seguir apagado, o hay un edge sin conexiones, no vuelva atrás el central: corrija hacia adelante.
3. En el panel, publique o deshaga los cambios sin aplicar de cada edge.

### 7.3 «No aplicada» después de publicar

1. En el panel, abra **Historial de versiones** del edge y vuelva a la versión anterior.
2. Con supervisor, el agente la toma solo. Sin supervisor, reinícielo en la PC.
3. Revise el log del agente. Una causa posible es un driver que ese agente no tiene: actualícelo antes de publicar otra vez.

### 7.4 El panel no deja publicar

La revisión señala qué corregir. Casos que puede traer un catálogo cargado por SQL:

- intervalo de lectura en 0;
- dos equipos con el mismo número de esclavo en una conexión;
- esclavos fuera de 1 a 247 (248 a 255 no son válidos).

### 7.5 Conexión `Unknown`, de solo lectura

Una conexión que el central creó sola quedó con driver `Unknown` y el panel no permite editarla. Corrija el driver por SQL y complete el resto en el panel:

```sql
UPDATE connections c SET driver_type = 'SerialAscii', updated_at = NOW()
FROM edges e
WHERE e.id = c.edge_id AND e.edge_code = '<edge>' AND c.connection_code = '<conexion>'
  AND c.driver_type = 'Unknown';
```

Si el edge está administrado, el cambio queda pendiente hasta publicarlo.

### 7.6 Actualizar con la semilla

`docker/db-seed.sh` no modifica los edges administrados: los omite y lo informa al terminar. `SEED_OVERWRITE_MANAGED=1` obliga a pisar su borrador; el edge no cambia hasta que se publique.
