# Módulo de configuración, etapa 1: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar de alta, editar, publicar y seguir conexiones, equipos y tags desde el panel, sin SQL.

**Architecture:** Las tablas del catálogo pasan a ser el borrador y `edge_config_versions` guarda lo que el edge recibe. El central suma un módulo `config` (catálogo, validación, diferencias, publicación, estado) y `web-ui-v2` una página `/config`. La gramática de direcciones se extrae a un crate puro que comparten central y edge.

**Tech Stack:** Rust 1.90, axum 0.7, tokio-postgres 0.7, Postgres; React 19, TanStack Router/Query, react-hook-form, zod 4, vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-modulo-configuracion-design.md`. La etapa 2 (plantillas) queda fuera de este plan.

## Antes de empezar

1. **Cambios sin confirmar.** El driver S7, 38 archivos modificados y varios nuevos de `web-ui-v2` no están en git. Este plan se apoya en ellos. El equipo debe decidir cómo confirmarlos **antes** de crear la rama o el worktree; un worktree desde `469bf53` no los tendría. No mezclarlos con los commits de este plan.
2. **Postgres de prueba.** Los tests de contrato **pasan sin probar nada** si falta `CENTRAL_PG_DSN`. Usar siempre una base descartable, nunca la local de trabajo:

```powershell
docker run -d --name ifascada-cfgtest -e POSTGRES_PASSWORD=postgres -p 45433:5432 postgres:16
$env:CENTRAL_PG_DSN = "host=127.0.0.1 port=45433 user=postgres password=postgres dbname=postgres"
```

## Global Constraints

- Los agentes ya instalados deben seguir funcionando. Al protocolo solo se le agregan campos opcionales.
- Un edge sin versiones publicadas recibe exactamente los mismos bytes de payload que hoy.
- `connection_code`, `device_code` y `tag_code` no se editan una vez publicados.
- `tag_code` nuevo: único en todo el central. `edge_code` nuevo: también, porque la configuración se busca solo por ese código.
- Guardar un formulario modifica solo las claves que maneja; el resto de `metadata_json` queda intacto.
- Ver es libre; toda escritura de `/api/config/*` exige la clave `CENTRAL_CONFIG_EDIT_KEY`. Sin esa variable, la edición está deshabilitada.
- Aplicar usa `edge_control_command`, nunca `config/apply` por MQTT.
- Migración nueva: `0024` (la `0023` es del módulo de diagramas), reaplicable, agregada a `docker/db-seed.sh`. En producción se aplica **antes** de desplegar el central nuevo.
- En esta PC, compilar con `CARGO_BUILD_JOBS=2`: sin límite, el workspace ya agotó la memoria.
- `central-server` no puede depender de `infrastructure`: arrastra `tokio-serial` y su dependencia de `libudev` en Linux.
- Errores de la API nueva: JSON `{"code": "...", "message": "..."}`, con `message` en español. `ApiError.userMessage` ya lo lee.
- Textos de interfaz en `es.ts` y `en.ts`. Lint es `npm run lint` (oxlint). Correr vitest desde `D:\ifascada\web-ui-v2`, con la `D:` en mayúscula.

## Review Focus

1. **Metadatos en formato antiguo** (sin la clave `transport`, o con `serial` en la raíz): editar un campo no debe dejar huérfanos los demás. → Tarea 9
2. **Dos personas a la vez**, o un cambio entre revisar y aplicar: se avisa y no se pisa ni se publica algo no revisado. → Tareas 4 y 6
3. **Volver atrás con un latido viejo**: el edge caído no debe figurar «aplicada» por un hash anterior a la publicación. → Tarea 6
4. **Terminador y regex de balanzas**: `\r` se muestra como texto y se guarda como retorno de carro real; las barras de la regex no se duplican. → Tarea 9
5. **Nombre de operador con tilde o ñ**: debe llegar completo a la auditoría aunque viaje en un encabezado HTTP. → Tareas 4 y 7

## Estructura de archivos

| Archivo | Responsabilidad |
|---|---|
| `crates/driver-config/src/{lib,modbus,s7,serial,tag}.rs` | Gramática y parámetros de drivers, sin E/S |
| `crates/central-server/migrations/0024_config_publishing.sql` | Versiones, auditoría y `enabled` |
| `crates/central-server/src/config/payload.rs` | Armar el payload desde el catálogo |
| `.../config/versions.rs` | Leer, crear versión base, publicar y volver atrás |
| `.../config/catalog.rs` | Lectura del árbol y escrituras |
| `.../config/validate.rs`, `diff.rs`, `apply_state.rs` | Funciones puras |
| `.../config/auth.rs`, `routes.rs`, `error.rs` | Clave, rutas y errores HTTP |
| `web-ui-v2/src/lib/config-{schemas,client}.ts` | Contrato HTTP |
| `web-ui-v2/src/store/config-session.ts` | Nombre y clave, hasta cerrar la pestaña |
| `web-ui-v2/src/components/config/*` | Página, árbol, formularios y diálogos |

---

### Task 1: Crate `driver-config`

**Files:**
- Create: `crates/driver-config/Cargo.toml`, `src/lib.rs`, `src/modbus.rs`, `src/s7.rs`, `src/serial.rs`, `src/tag.rs`
- Modify: `Cargo.toml` (members), `crates/infrastructure/Cargo.toml`, `crates/infrastructure/src/drivers/{modbus_shared,s7,serial_ascii}.rs`, `crates/edge-agent/Cargo.toml`, `crates/edge-agent/src/bootstrap.rs`, `.github/workflows/{central-server,edge-agent}.yml` (sumar `cargo test --package driver-config`)

**Interfaces — Produces** (dependencias permitidas: `domain`, `serde`, `serde_json`, `regex`):

```rust
pub mod modbus { pub struct ModbusPoint; impl ModbusPoint { pub fn parse(source: &str) -> Result<Self, DomainError>; } }
pub mod s7     { pub fn parse_tag(source: &str) -> Result<S7Tag, DomainError>; }
pub mod serial { pub fn parse_output_mode(source: &str) -> Result<SerialOutputMode, DomainError>;
                 pub fn compile_frame(c: &FrameConfig) -> Result<CompiledFrame, DomainError>;
                 pub fn compile_parser(c: &ParserConfig) -> Result<CompiledParser, DomainError>; }
pub mod tag    { pub fn parse_value_type(s: &str) -> Result<TagValueType, DomainError>;
                 pub fn parse_update_mode(mode: Option<&str>, interval_ms: Option<u64>) -> Result<TagUpdateMode, DomainError>; }
```

Es un **traslado sin cambios de comportamiento**. Se mueven también los tipos que esas funciones usan, incluidos `FrameConfig` y `ParserConfig` con sus valores por defecto. Lectura, escritura y agrupación por lotes se quedan en `infrastructure`.

- [ ] **Step 1:** Anotar la línea base: `cargo test -p infrastructure -p edge-agent`. Guardar la cantidad de tests aprobados.
- [ ] **Step 2:** Escribir los tests en cada módulo nuevo:

```rust
#[test] fn s7_con_condicion()  { assert!(s7::parse_tag("v:8036:f32|valid=v:8336:i16=1").is_ok()); }
#[test] fn s7_area_invalida()  { assert!(s7::parse_tag("x:1:f32").is_err()); }
#[test] fn modbus_con_escala() { assert!(modbus::ModbusPoint::parse("hr:100:i16:0.1").is_ok()); }
#[test] fn modbus_incompleto() { assert!(modbus::ModbusPoint::parse("hr:100").is_err()); }
#[test] fn serial_modos()      { assert!(serial::parse_output_mode("scale:compound").is_ok());
                                 assert!(serial::parse_output_mode("otro").is_err()); }
#[test] fn tipo_y_modo()       { assert!(tag::parse_value_type("decimal").is_err());
                                 assert!(tag::parse_update_mode(Some("on_message"), None).is_ok()); }
```

- [ ] **Step 3:** `cargo test -p driver-config` → falla al compilar.
- [ ] **Step 4:** Mover el código, junto con los tests unitarios que lo cubren, y reemplazar los originales por `use driver_config::...`.
- [ ] **Step 5:** `cargo test -p driver-config -p infrastructure -p edge-agent` → todo aprobado y ningún test perdido respecto del paso 1.
- [ ] **Step 6:** Commit: `refactor(drivers): extraer la gramatica de configuracion a driver-config`

### Task 2: Motivo de falla, versión y drivers del agente

**Files:**
- Modify: `crates/application/src/runtime/{event_bus,connection_runtime}.rs`, `crates/edge-agent/src/{main,mqtt_bridge}.rs`, `crates/central-server/src/messages.rs`, `crates/central-server/src/persistence/postgres.rs`
- Test: tests unitarios de `mqtt_bridge.rs` y `messages.rs`; `crates/central-server/tests/connection_reason_tests.rs`

**Interfaces — Produces:**
- `RuntimeEvent::ConnectionStateChanged` y `ConnectionStateMqttMessage` / `ConnectionStateMessage`: `reason: Option<String>`.
- `EdgeHealthMqttMessage` / `HealthRuntimeMessage`: `agent_version: Option<String>`, `supported_drivers: Option<Vec<String>>`. El central guarda el latido **desde su struct**, así que un campo que falte ahí se pierde.
- En los mensajes, todos con `#[serde(default, skip_serializing_if = "Option::is_none")]`.
- `MqttBridgeConfig.supported_drivers: Vec<String>`, con los nombres que registra `main.rs` (una sola lista para registrar e informar).

- [ ] **Step 1:** Tests que fallan:

```rust
// messages.rs
#[test] fn mensajes_de_agentes_viejos_siguen_validos() {
    let m: ConnectionStateMessage = serde_json::from_value(json!({"schema_version":1,"source":"e","connection_id":"c","state":"Failed","timestamp":"2026-12-23T00:00:00Z"})).unwrap();
    assert_eq!(m.reason, None);
}
// connection_reason_tests.rs (Postgres; aplica 0001,0003,0005,0006,0009,0010,0011,0012,0016)
// 1. failed + reason "COM3: access denied"  -> reason guardado
// 2. connecting sin reason                  -> conserva "COM3: access denied"
// 3. connected                              -> reason NULL
```

- [ ] **Step 2:** `cargo test -p central-server reason` y `cargo test -p central-server mensajes_de_agentes` → fallan.
- [ ] **Step 3:** Implementar. `record_connection_failure(&mut self, reason: String)` publica el error recortado a 300 caracteres (por `chars`, no por bytes). En `insert_connection_state`, el `ON CONFLICT` hoy ni siquiera actualiza `reason`:

```sql
reason = CASE WHEN EXCLUDED.state = 'connected' THEN NULL
              ELSE COALESCE(EXCLUDED.reason, connection_current_state.reason) END
```

- [ ] **Step 4:** `cargo test -p application -p edge-agent -p central-server` → aprobado.
- [ ] **Step 5:** Commit: `feat(edge,central): informar motivo de falla, version y drivers del agente`

### Task 3: Versiones publicadas

**Files:**
- Create: `crates/central-server/migrations/0024_config_publishing.sql`, `crates/central-server/src/config/{mod,payload,versions}.rs`, `crates/central-server/tests/common/mod.rs`
- Modify: `crates/central-server/src/{lib,api}.rs`, `docker/db-seed.sh`, listas de migraciones de los tests que consultan `/api/edge/config/*`
- Test: `crates/central-server/tests/config_versions_tests.rs`

**Interfaces — Produces:**

```sql
ALTER TABLE connections ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE devices     ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;
CREATE TABLE IF NOT EXISTS edge_config_versions (
  id BIGSERIAL PRIMARY KEY, edge_id BIGINT NOT NULL REFERENCES edges(id), version INT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('baseline','publish','rollback')), source_version INT,
  payload_json TEXT NOT NULL,          -- TEXT, no JSONB: el hash se calcula sobre los bytes exactos
  config_hash TEXT NOT NULL, author TEXT NOT NULL, comment TEXT, restart_request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (edge_id, version));
CREATE TABLE IF NOT EXISTS config_audit_events (
  id BIGSERIAL PRIMARY KEY, ts TIMESTAMPTZ NOT NULL DEFAULT now(), edge_id BIGINT NOT NULL REFERENCES edges(id),
  operator TEXT NOT NULL, action TEXT NOT NULL, entity_kind TEXT NOT NULL, entity_code TEXT NOT NULL,
  before_json JSONB, after_json JSONB);
CREATE INDEX IF NOT EXISTS idx_config_audit_edge_ts ON config_audit_events (edge_id, ts DESC);
```

```rust
pub enum PayloadMode { Legacy, Draft }   // Legacy: igual que hoy. Draft: omite lo desactivado.
pub async fn build_payload<C: GenericClient>(c: &C, edge_code: &str, mode: PayloadMode) -> Result<Option<String>, tokio_postgres::Error>;
pub fn payload_hash(payload: &str) -> String;
pub struct ConfigVersion { pub version: i32, pub kind: String, pub payload_json: String, pub config_hash: String,
    pub author: String, pub comment: Option<String>, pub restart_request_id: Option<String>, pub created_at: DateTime<Utc> }
pub async fn latest_version<C: GenericClient>(c: &C, edge_code: &str) -> Result<Option<ConfigVersion>, tokio_postgres::Error>;
pub async fn ensure_baseline(tx: &Transaction<'_>, edge_id: i64, edge_code: &str, author: &str) -> Result<(), tokio_postgres::Error>;
```

`tests/common/mod.rs`: `test_dsn() -> Option<String>`, `connect_pg`, `run_migrations` (lista hasta `0024`, más `0020`), `free_port`, `wait_health`, `spawn_api(edit_key: Option<&str>) -> String` (URL base) y `seed_scale_edge(&Client) -> SeededEdge { site, edge, conn, device, tag }`, tomados de `api_edge_config_contract_tests.rs`.

- [ ] **Step 1:** Tests que fallan:

```rust
// sin_versiones_el_payload_no_cambia: runtime == build_payload(Legacy); con un tag enabled=false, el tag sigue presente
// con_version_publicada_ignora_el_borrador: ensure_baseline; UPDATE del nombre de la conexión por SQL;
//     enroll, check y runtime devuelven el hash de la versión 1
// base_de_edge_sin_conexiones: payload == r#"{"automations":[],"connections":[]}"#, no el archivo de ejemplo
// modo_borrador_omite_desactivados: tag, equipo (también en device_unit_map) y conexión con enabled=false no aparecen
// migracion_reaplicable: ejecutar 0024 dos veces no falla
```

- [ ] **Step 2:** `cargo test -p central-server --test config_versions_tests` → falla.
- [ ] **Step 3:** Escribir la migración. Mover `build_runtime_payload_from_db` y sus funciones auxiliares a `payload.rs` sin alterar orden ni valores por defecto. `read_runtime_payload_and_hash` devuelve la última versión y, si no hay, sigue el camino actual.
- [ ] **Step 4:** Agregar `0024` al final de la lista en `db-seed.sh`.
- [ ] **Step 5:** `cargo test -p central-server` → aprobado, incluidos los tests de contrato anteriores.
- [ ] **Step 6:** Commit: `feat(central): servir al edge la ultima configuracion publicada`

### Task 4: API del catálogo con clave de edición

**Files:**
- Create: `crates/central-server/src/config/{auth,error,catalog,routes}.rs`
- Modify: `crates/central-server/src/{api,main}.rs`, `Cargo.toml` (`percent-encoding = "2"`), todos los tests que construyen `ApiState` (`config: Default::default()`), `docker-compose.scada.yml` y plantillas `.env`
- Test: `crates/central-server/tests/config_catalog_tests.rs`

**Interfaces — Produces:**

```rust
#[derive(Clone, Default)] pub struct ConfigEditSettings { pub dsn: Option<String>, pub edit_key: Option<String> }  // ApiState.config
pub struct Operator(pub String);                    // extractor: exige la clave y devuelve el nombre
pub struct ConfigError { pub status: StatusCode, pub code: &'static str, pub message: String }  // IntoResponse
pub fn router() -> Router<ApiState>;                // api.rs lo une con .merge()
pub fn merge_patch(target: &mut Value, patch: &Value);   // RFC 7396: null elimina la clave
```

Encabezados: `x-config-key` y `x-config-operator` (este, codificado con porcentaje en UTF-8). La clave se compara por su SHA-256.

| Ruta | Cuerpo |
|---|---|
| `POST /api/config/session` | — → `{"ok":true}`, para comprobar la clave |
| `GET /api/config/edges/:edge` | — → árbol |
| `POST /api/config/edges` | `site_code, edge_code, name` |
| `PATCH /api/config/edges/:edge` | `name, revision` |
| `POST .../connections` | `code, name, driver_type, metadata_json` |
| `POST .../devices` | `code, name, connection_code, metadata_json` |
| `POST .../tags` | `code, name, device_code, canonical, value_type, source, unit, metadata_json` |
| `PATCH .../{connections,devices,tags}/:code` | `revision` + campos a cambiar; `metadata_patch` **o** `metadata_json`, no ambos |
| `DELETE .../{connections,devices,tags}/:code?revision=` | — |

Los edges, conexiones, equipos y tags del árbol llevan `code, name, revision`; los tres últimos, además, `metadata_json, enabled, in_published` (está en la versión vigente) y `ever_published` (estuvo en alguna).
- **Conexión:** `driver_type, editable, state, severity, reason, last_change_at, devices`.
- **Tag:** `canonical, value_type, source, unit, value, quality, ts`.
- **Raíz:** `edge, connections, orphan_devices` (equipos sin conexión, solo lectura).

`revision` es `xmin::text` de la fila, así también detecta cambios hechos por SQL. Cada escritura abre su propia conexión con `dsn`, bloquea el edge (`SELECT ... FOR UPDATE`), llama a `ensure_baseline`, escribe y audita, todo en una transacción.

- [ ] **Step 1:** Tests que fallan (nombre → resultado):

```rust
// sin_clave_configurada            -> 503 "edit_disabled"
// clave_incorrecta                 -> 401 "bad_key" y nada escrito
// lectura_sin_clave                -> 200
// operador_con_enie                -> header "Mu%C3%B1oz" queda "Muñoz" en config_audit_events
// alta_completa_de_balanza         -> conexión, equipo y tag creados; el árbol los trae con in_published=false
// conexion_sin_estado_aparece      -> state null, presente en el árbol
// patch_conserva_claves_ajenas     -> {"timeouts":{"request_timeout_ms":500}} no toca "automations" ni "parser"
// revision_vieja                   -> 409 "stale_revision" y conserva el primer cambio
// tag_code_repetido_en_otro_edge   -> 409 "duplicate_code"
// edge_code_repetido_en_otro_sitio -> 409 "duplicate_code"
// canonico_invalido                -> 422 "invalid_canonical"
// borrar_publicado                 -> 409 "already_published"; borrar uno nunca publicado -> 200
// cambiar_codigo                   -> 422: el PATCH rechaza campos desconocidos
// driver_no_soportado              -> editable=false y PATCH 409 "read_only"
// primera_edicion_crea_base        -> versión 1 con el payload previo a la edición
```

- [ ] **Step 2:** `cargo test -p central-server --test config_catalog_tests` → falla.
- [ ] **Step 3:** Implementar. En tags, `enabled` se expone aparte, pero se guarda en `metadata_json.enabled`. Un borrado con dependencias (SQLSTATE `23503`) responde 409 `has_dependencies`.
- [ ] **Step 4:** Leer `CENTRAL_CONFIG_EDIT_KEY` en `main.rs`; vacía equivale a ausente. En compose y `.env`, dejarla vacía por defecto y con un comentario.
- [ ] **Step 5:** `cargo test -p central-server` → aprobado.
- [ ] **Step 6:** Commit: `feat(central): API de catalogo con clave de edicion y auditoria`

### Task 5: Validación y diferencias

**Files:**
- Create: `crates/central-server/src/config/{validate,diff}.rs`
- Modify: `crates/central-server/Cargo.toml` (`driver-config`), `config/routes.rs`
- Test: tests unitarios en ambos módulos y `crates/central-server/tests/config_review_tests.rs`

**Interfaces — Produces:**

```rust
pub struct ConfigIssue { pub entity: &'static str, pub code: String, pub field: String, pub message: String }
pub fn validate_payload(draft: &Value) -> Vec<ConfigIssue>;
pub struct FieldChange  { pub path: String, pub before: Value, pub after: Value }
pub struct ConfigChange { pub entity: &'static str, pub code: String, pub kind: &'static str /* added|changed|removed */, pub fields: Vec<FieldChange> }
pub fn diff_payload(published: &Value, draft: &Value) -> Vec<ConfigChange>;
```

`GET /api/config/edges/:edge/review` → `{ draft_hash, base_version, changes, issues }`. Sin versiones, compara contra el payload `Legacy` y `base_version` es `null`.

- [ ] **Step 1:** Tests que fallan. `validate_payload` debe señalar:

| Caso | `field` |
|---|---|
| Dirección inválida para el driver | `source` |
| `field:x` que no existe en `parser.fields` | `source` |
| Tipo de valor o modo de actualización desconocido | `value_type` / `update_mode` |
| Intervalo 0 en modos con sondeo | `interval_ms` |
| Falta `host` (S7, ModbusTCP) | `transport.host` |
| Falta el puerto serie, salvo con `mock.enabled` | `transport.serial.port` |
| `COM3` y `com3` en dos conexiones activas | `transport.serial.port` |
| Regex de `parser` o `frame` inválida | `parser` / `frame` |
| Esclavo ausente (sin `unit_id`), fuera de 1–247 o repetido | `modbus.slave_id` |

  Además: la balanza de `0022`, un termohigrómetro S7 y un `ModbusTCP` válidos devuelven `[]`. `diff_payload` devuelve `[]` para payloads iguales, y detecta alta, cambio (`before`/`after` del campo exacto), baja y cambios en `automations`. Un tag que cambia de equipo es `changed`, no baja y alta.

- [ ] **Step 2:** `cargo test -p central-server config::` → falla.
- [ ] **Step 3:** Implementar con `driver-config`, sin repetir gramáticas. El puerto `COM10` que `payload.rs` pone por defecto en ModbusRTU ocultaría la falta de puerto: la ruta `review` también comprueba en el catálogo que exista `transport.serial.port` o `serial.port`.
- [ ] **Step 4:** Test HTTP: editar el nombre de un tag por la API → `review` devuelve un solo cambio, `issues` vacío y `base_version` 1.
- [ ] **Step 5:** `cargo test -p central-server` → aprobado.
- [ ] **Step 6:** Commit: `feat(central): validar el borrador y mostrar cambios sin aplicar`

### Task 6: Publicar, volver atrás y estado de aplicación

**Files:**
- Create: `crates/central-server/src/config/apply_state.rs`
- Modify: `config/{versions,routes,catalog}.rs`
- Test: tests unitarios de `apply_state.rs` y `crates/central-server/tests/config_publish_tests.rs`

**Interfaces — Produces:**

```rust
pub enum ApplyState { Unmanaged, Applied, Applying, WaitingRestart, WaitingEdge, NotApplied }  // JSON en snake_case
pub struct ApplyInput { pub published: Option<PublishedInfo>, pub order: Option<OrderInfo>, pub reported_hash: Option<String>,
    pub last_health_at: Option<DateTime<Utc>>, pub edge_online: bool, pub now: DateTime<Utc> }
pub struct PublishedInfo { pub hash: String, pub is_baseline: bool, pub created_at: DateTime<Utc> }
pub struct OrderInfo { pub delivered_at: Option<DateTime<Utc>>, pub completed_at: Option<DateTime<Utc>> }
pub fn apply_state(i: &ApplyInput) -> ApplyState;
```

Reglas, en orden; gana la primera que se cumple:

1. Sin versión → `Unmanaged`.
2. Hash informado igual al publicado, y versión base **o** latido posterior a la publicación → `Applied`.
3. Orden completada: hace 180 s o menos → `Applying`; más → `NotApplied`, aunque el edge figure apagado.
4. Orden entregada hace 180 s o menos → `Applying`.
5. Edge apagado → `WaitingEdge`.
6. Orden sin entregar y publicación de hace 60 s o menos → `Applying`.
7. Resto → `WaitingRestart`.

| Ruta | Detalle |
|---|---|
| `GET /api/config/edges` | Por edge: `site_code, edge_code, name, revision, last_seen_at, online, published_version, pending_changes, apply_state, reported_hash, agent_version`. Incluye los que nunca reportaron |
| `GET .../versions` | Sin `payload_json` |
| `POST .../publish` | `{ draft_hash, comment?, confirm_drivers }` |
| `POST .../rollback` | `{ version, expected_version, comment? }` |

El `edge` del árbol usa el mismo resumen que la lista.

- [ ] **Step 1:** Tests unitarios: uno por regla, más los bordes de 60 y 180 s, y `latido_anterior_a_la_vuelta_atras_no_es_aplicada` (hash igual, latido previo, no base → distinto de `Applied`).
- [ ] **Step 2:** Tests HTTP que fallan:

```rust
// publicar_ok              -> versión 2, orden 'restart' con request_id "cfg-{edge}-v2", runtime sirve el borrador
// publicar_con_errores     -> 422 "invalid_draft" con issues; sin versión ni orden
// borrador_cambio          -> draft_hash viejo: 409 "draft_changed"
// sin_cambios              -> 409 "nothing_to_publish"
// driver_faltante          -> el latido informa ["ModbusTCP"] y el borrador usa S7: 422 "unsupported_driver", aun confirmando
// driver_desconocido       -> latido sin lista y driver nuevo para ese edge: 409 "confirm_drivers"; con confirm_drivers=true, 200
// dos_publicaciones        -> la orden 'cfg-' anterior sin entregar queda cerrada; la de un reinicio manual no se toca
// volver_atras             -> versión nueva con los bytes de la elegida; el borrador no cambia y aparece como pendiente
// volver_atras_desactualizado -> expected_version viejo: 409 "version_changed"
```

- [ ] **Step 3:** `cargo test -p central-server --test config_publish_tests` → falla.
- [ ] **Step 4:** Implementar. Versión, orden y auditoría van en la misma transacción; `state.waiters.wake(&edge_code)` se llama **después** del commit.
- [ ] **Step 5:** `cargo test -p central-server` → aprobado.
- [ ] **Step 6:** Commit: `feat(central): publicar configuracion, volver atras y seguir su aplicacion`

### Task 7: Cliente web y sesión de edición

**Files:**
- Create: `web-ui-v2/src/lib/config-schemas.ts`, `config-client.ts`, `web-ui-v2/src/store/config-session.ts`, `web-ui-v2/src/components/config/unlock-dialog.tsx`
- Modify: `web-ui-v2/src/lib/api-client.ts` (exportar `request` y `getParsed`), `src/locales/{es,en}.ts`
- Test: `config-client.test.ts`, `config-session.test.ts`, `unlock-dialog.test.tsx`

**Interfaces — Produces:**
- Tipos inferidos con zod: `EdgeSummary`, `EdgeTree`, `ConnectionNode`, `DeviceNode`, `TagNode`, `ConfigReview`, `ConfigVersion`, `ApplyState`. `value` y `metadata_json` se validan de forma tolerante, como en `api-schemas.ts`.
- `configApi`: `listEdges, getTree, review, versions, checkSession, createEdge, updateEdge, createConnection, updateConnection, deleteConnection`, ídem `Device` y `Tag`, `publish, rollback`.
- `useConfigSession`: `{ operator, key, unlock(operator, key): Promise<void>, lock() }`, en `sessionStorage`.

- [ ] **Step 1:** Tests que fallan: las escrituras envían ambos encabezados y `Muñoz` sale como `Mu%C3%B1oz`; las lecturas no envían la clave; `unlock` no guarda nada si `checkSession` da 401; un 401 en cualquier escritura ejecuta `lock()`; el diálogo muestra el mensaje del servidor y distingue clave incorrecta de edición deshabilitada.
- [ ] **Step 2:** `npm test -- config` → falla.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm test`, `npm run typecheck` y `npm run lint` → sin errores.
- [ ] **Step 5:** Commit: `feat(web-ui-v2): cliente de configuracion y clave de edicion`

### Task 8: Página, árbol y seguimiento

**Files:**
- Create: `web-ui-v2/src/routes/config.tsx`, `web-ui-v2/src/components/config/{config-page,edge-list,edge-tree,apply-state-badge}.tsx`, `config-status.ts`
- Modify: `web-ui-v2/src/components/nav-config.ts`, `src/locales/{es,en}.ts`; `routeTree.gen.ts` se regenera
- Test: `config-status.test.ts`, `config-page.test.tsx`

**Interfaces — Produces:**

```ts
type NodeStatus = { lamp: "good" | "warn" | "bad" | "off"; labelKey: string; detail?: string };
export function connectionStatus(c: ConnectionNode, edgeOnline: boolean): NodeStatus;
export function tagStatus(t: TagNode, edgeOnline: boolean): NodeStatus;
export function applyStateText(e: EdgeSummary): { labelKey: string; tone: "ok" | "info" | "warn" | "error" };
```

Prioridad en conexión y tag: desactivado → sin aplicar (`!in_published`) → sin datos del edge → estado real.

- [ ] **Step 1:** Tests que fallan: cada estado de la tabla «Seguimiento» de la spec; un edge apagado nunca muestra «conectada»; falla sin `reason` muestra «con falla, sin detalle: este edge necesita actualizarse»; con `reason`, el motivo. En la página: el contador «3 cambios sin aplicar», los tags con valor y hora, un edge que nunca reportó, y los botones de edición que abren el desbloqueo si no hay sesión.
- [ ] **Step 2:** `npm test -- config` → falla.
- [ ] **Step 3:** Implementar según el boceto de la spec. Módulo de navegación «Configuración» con «Equipos» → `/config`; edge seleccionado en la URL (`?edge=`). Refresco cada 5 s. `off` se dibuja gris con texto: apagado no es falla. En pantallas angostas, la lista de edges va arriba del árbol.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run lint`, `npm run build` → sin errores.
- [ ] **Step 5:** Commit: `feat(web-ui-v2): arbol de configuracion con estado de conexiones`

### Task 9: Formularios

**Files:**
- Create: `web-ui-v2/src/components/config/{edge-form,connection-form,device-form,tag-form,advanced-json}.tsx`, `connection-patch.ts`, `tag-address.ts`, `code-proposals.ts`
- Modify: `edge-tree.tsx`, `src/locales/{es,en}.ts`
- Test: un `.test.ts` por cada módulo `.ts` y `config-forms.test.tsx`

**Interfaces — Produces:**

```ts
export function readConnectionForm(driver: DriverType, metadata: JsonObject): ConnectionFormValues;
export function buildConnectionPatch(driver: DriverType, metadata: JsonObject, before: ConnectionFormValues, after: ConnectionFormValues): JsonObject;
export function showControlChars(s: string): string;   // CR real → "\\r"
export function parseControlChars(s: string): string;  // "\\r" → CR real
export function parseAddress(driver: DriverType, source: string): AddressFields | null;  // null: solo texto
export function formatAddress(driver: DriverType, fields: AddressFields): string;
export function proposeTagCode(device: string, tag: string): string;
export function proposeCanonical(ctx: { site: string; area?: string; line?: string; device: string; signal: string }): string;
```

- [ ] **Step 1:** Tests que fallan:

```ts
// buildConnectionPatch: solo incluye campos modificados; sin cambios devuelve {}
// S7 sin "transport" en metadata: cambiar host -> { host }, no { transport: { host } }
// serie con "serial" en la raíz: cambiar port -> { serial: { port } }
// metadata nueva y vacía -> { transport: { host, port, ... } }
expect(showControlChars("\r")).toBe("\\r");
expect(parseControlChars("\\r\\n")).toBe("\r\n");
// la regex de 0022 pasa por readConnectionForm y buildConnectionPatch sin alterarse
expect(formatAddress("S7", { area: "v", offset: "8036", type: "f32" })).toBe("v:8036:f32");
// parseAddress conserva "|valid=v:8336:i16=1" al cambiar solo el offset
expect(parseAddress("ModbusTCP", "hr:100:i16:0.1")).toMatchObject({ area: "hr", address: "100", type: "i16", scale: "0.1" });
expect(proposeTagCode("TH-B01", "Temperatura")).toBe("tag_th_b01_temperatura");
expect(proposeCanonical({ site: "plant-a", device: "TH-B01", signal: "Humedad relativa" })).toMatch(CANONICAL_RE);
```

  En los formularios: el código es de solo lectura si `ever_published`; el JSON avanzado inválido no se envía; un 409 `stale_revision` conserva lo escrito y ofrece recargar; «Desactivar» aparece para lo publicado y «Eliminar» solo para lo que nunca se publicó.

- [ ] **Step 2:** `npm test -- config` → falla.
- [ ] **Step 3:** Implementar en paneles `Sheet` con react-hook-form. Los valores por defecto son los de `driver-config` y los drivers: puertos 102 y 502, rack 0, slot 1, 9600 8N1. «Editar como JSON» envía `metadata_json` completo; el formulario envía `metadata_patch`. «Agregar equipo» encadena conexión (nueva o existente) → equipo → tags; cada paso se guarda en el borrador.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run lint`, `npm run build` → sin errores.
- [ ] **Step 5:** Commit: `feat(web-ui-v2): alta y edicion de conexiones, equipos y tags`

### Task 10: Revisar, aplicar y volver atrás en la interfaz

**Files:**
- Create: `web-ui-v2/src/components/config/{review-dialog,versions-sheet}.tsx`
- Modify: `config-page.tsx`, `src/locales/{es,en}.ts`
- Test: `review-dialog.test.tsx`, `versions-sheet.test.tsx`

- [ ] **Step 1:** Tests que fallan: muestra valor anterior y nuevo; con `issues`, «Aplicar» está deshabilitado y cada error abre el elemento correspondiente; avisa «Se reiniciará el edge y todas sus conexiones se interrumpirán unos segundos»; envía el `draft_hash` revisado; `draft_changed` recarga la revisión y pide confirmar de nuevo; `confirm_drivers` nombra el driver y exige marcar una casilla; `not_applied` ofrece volver a la versión anterior; volver atrás pide confirmación y aclara que el borrador se conserva.
- [ ] **Step 2:** `npm test -- config` → falla.
- [ ] **Step 3:** Implementar. Mientras el estado sea `applying`, refrescar cada 2 s.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run lint`, `npm run build` → sin errores.
- [ ] **Step 5:** Commit: `feat(web-ui-v2): revisar, aplicar y volver atras una configuracion`

### Task 11: Verificación real y documentación

**Files:**
- Modify: `docs/edge-signed-runtime-config.md`, `docs/runbook-core-operations.md`, `CHANGELOG.md`

- [ ] **Step 1:** Levantar central, web, broker y un edge **de prueba** con driver `Simulator`, sobre una base descartable. No usar lcc01, lcc02, prd01 ni th-mp01.
- [ ] **Step 2:** Verificar los criterios de la spec que tocan a esta etapa y guardar capturas:
  - Criterio 1: balanza como la de `0022`, con `mock.enabled`, dada de alta solo desde el panel; se ve el peso.
  - Criterio 3: reiniciar el edge con cambios sin aplicar; `config_hash` sigue siendo el publicado.
  - Criterio 4: aplicar sin supervisor; el proceso sigue vivo y aparece «Esperando reinicio».
  - Criterio 5: editar un nombre en una conexión con automatizaciones; el payload las conserva iguales.
  - Criterio 6: publicar un driver que ese agente no tiene (compilado sin registrarlo y sin informar la lista) → «No aplicada»; volver atrás lo recupera.
- [ ] **Step 3:** Documentar: borrador y publicación; `CENTRAL_CONFIG_EDIT_KEY` y su límite (compartida y sin cifrar por HTTP); que un cambio por SQL en un edge administrado queda pendiente hasta publicarlo; orden de despliegue (migración `0024` → central → web → agentes); y que volver a un central anterior haría que el edge lea otra vez el borrador en vivo.
- [ ] **Step 4:** `cargo test --workspace` con `CENTRAL_PG_DSN`, y `npm test` y `npm run build` → aprobado. Quitar el contenedor `ifascada-cfgtest`.
- [ ] **Step 5:** Commit: `docs: configuracion desde el panel, publicacion y despliegue`
