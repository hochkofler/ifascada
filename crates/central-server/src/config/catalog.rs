//! El catalogo (borrador) de un edge: el arbol que muestra el panel y sus escrituras.

use super::payload::{canonical_driver, tag_enabled};
use super::review::{review_draft, ConfigReview};
use super::versions::{ensure_baseline, published_codes, PublishedCodes};
use super::ConfigError;
use crate::api::{connect_read_client, default_edge_stale_after_secs, ApiState};
use crate::naming::validate_canonical_tag_name;
use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use tokio_postgres::{Client, GenericClient, IsolationLevel, Row, Transaction};
use tracing::error;

/// Serializa las altas de `tag_code` y `edge_code`: son unicos en todo el central, pero la base
/// solo lo exige por equipo y por sitio, y el bloqueo del edge no alcanza a los demas edges.
const UNIQUE_CODES_LOCK: i64 = 86_234_106;

// ---------------------------------------------------------------------------
// Lectura

#[derive(Debug, Serialize)]
pub struct EdgeTree {
    edge: EdgeSummary,
    connections: Vec<ConnectionNode>,
    /// Equipos sin conexion: el edge no los recibe, asi que son de solo lectura.
    orphan_devices: Vec<DeviceNode>,
}

#[derive(Debug, Serialize)]
struct EdgeSummary {
    site_code: String,
    edge_code: String,
    name: String,
    revision: String,
    last_seen_at: Option<DateTime<Utc>>,
    online: bool,
}

/// Lo comun a conexiones, equipos y tags.
#[derive(Debug, Serialize)]
struct Node {
    code: String,
    name: String,
    revision: String,
    metadata_json: Value,
    enabled: bool,
    /// Esta en la version vigente.
    in_published: bool,
    /// Estuvo en alguna version.
    ever_published: bool,
}

#[derive(Debug, Serialize)]
struct ConnectionNode {
    #[serde(flatten)]
    node: Node,
    driver_type: String,
    editable: bool,
    state: Option<String>,
    severity: Option<String>,
    reason: Option<String>,
    last_change_at: Option<DateTime<Utc>>,
    devices: Vec<DeviceNode>,
}

#[derive(Debug, Serialize)]
struct DeviceNode {
    #[serde(flatten)]
    node: Node,
    tags: Vec<TagNode>,
}

#[derive(Debug, Serialize)]
struct TagNode {
    #[serde(flatten)]
    node: Node,
    canonical: Option<String>,
    value_type: String,
    source: String,
    unit: Option<String>,
    value: Option<Value>,
    quality: Option<String>,
    ts: Option<DateTime<Utc>>,
}

/// Que se publicaria ahora y que lo impide. No escribe: ni siquiera la version base.
pub async fn read_review(c: &mut Client, edge_code: &str) -> Result<ConfigReview, ConfigError> {
    let tx = c
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    let edge = find_edge(&tx, edge_code, "").await?;
    review_draft(&tx, edge.id, edge_code).await
}

pub async fn read_tree(c: &Client, edge_code: &str) -> Result<EdgeTree, ConfigError> {
    let edge = find_edge(c, edge_code, "").await?;
    let seen = c
        .query_opt(
            "SELECT last_seen_at,
                    GREATEST(0, EXTRACT(EPOCH FROM (NOW() - last_seen_at))::bigint) <= $2
             FROM edge_current_state WHERE edge_id = $1",
            &[&edge.id, &default_edge_stale_after_secs()],
        )
        .await?;
    let connection_rows = c
        .query(
            "SELECT c.connection_code, c.name, c.xmin::text, c.metadata_json, c.enabled,
                    c.id, c.driver_type, s.state, s.severity, s.reason, s.last_change_at
             FROM connections c
             LEFT JOIN connection_current_state s ON s.connection_id = c.id
             WHERE c.edge_id = $1
             ORDER BY c.id",
            &[&edge.id],
        )
        .await?;
    let device_rows = c
        .query(
            "SELECT d.device_code, d.name, d.xmin::text, d.metadata_json, d.enabled, d.id, c.id
             FROM devices d
             LEFT JOIN connections c ON c.id = d.connection_id AND c.edge_id = d.edge_id
             WHERE d.edge_id = $1
             ORDER BY d.id",
            &[&edge.id],
        )
        .await?;
    let tag_rows = c
        .query(
            "SELECT t.tag_code, t.name, t.xmin::text, t.metadata_json, t.device_id,
                    t.tag_code_canonical, t.value_type, t.source, t.unit,
                    s.value_json, s.quality_json->>'status', s.ts
             FROM tags t
             JOIN devices d ON d.id = t.device_id
             LEFT JOIN tag_current_state s ON s.tag_id = t.id
             WHERE d.edge_id = $1
             ORDER BY t.id",
            &[&edge.id],
        )
        .await?;
    let published = published_codes(c, edge.id, edge_code).await?;

    let node = |row: &Row, enabled: bool, codes: fn(&PublishedCodes, &str) -> bool| {
        let code: String = row.get(0);
        Node {
            in_published: codes(&published.current, &code),
            ever_published: codes(&published.ever, &code),
            code,
            name: row.get(1),
            revision: row.get(2),
            metadata_json: row.get(3),
            enabled,
        }
    };

    let mut tags: HashMap<i64, Vec<TagNode>> = HashMap::new();
    for row in &tag_rows {
        let enabled = tag_enabled(&row.get(3));
        tags.entry(row.get(4)).or_default().push(TagNode {
            node: node(row, enabled, |p, code| p.tags.contains(code)),
            canonical: row.get(5),
            value_type: row.get(6),
            source: row.get(7),
            unit: row.get(8),
            value: row.get(9),
            quality: row.get(10),
            ts: row.get(11),
        });
    }
    let mut devices: HashMap<Option<i64>, Vec<DeviceNode>> = HashMap::new();
    for row in &device_rows {
        devices.entry(row.get(6)).or_default().push(DeviceNode {
            node: node(row, row.get(4), |p, code| p.devices.contains(code)),
            tags: tags.remove(&row.get(5)).unwrap_or_default(),
        });
    }
    let connections = connection_rows
        .iter()
        .map(|row| {
            let driver_type: String = row.get(6);
            ConnectionNode {
                node: node(row, row.get(4), |p, code| p.connections.contains(code)),
                editable: canonical_driver(&driver_type).is_some(),
                driver_type,
                state: row.get(7),
                severity: row.get(8),
                reason: row.get(9),
                last_change_at: row.get(10),
                devices: devices.remove(&Some(row.get(5))).unwrap_or_default(),
            }
        })
        .collect();

    Ok(EdgeTree {
        edge: EdgeSummary {
            site_code: edge.site_code,
            edge_code: edge_code.to_string(),
            name: edge.name,
            revision: edge.revision,
            last_seen_at: seen.as_ref().map(|row| row.get(0)),
            online: seen.is_some_and(|row| row.get(1)),
        },
        connections,
        orphan_devices: devices.remove(&None).unwrap_or_default(),
    })
}

pub(super) struct EdgeRow {
    pub(super) id: i64,
    site_code: String,
    name: String,
    revision: String,
}

/// El catalogo se consulta por `edge_code` solo: si dos sitios lo comparten no se puede saber de
/// cual se habla, y leer o publicar mezclaria los dos.
pub(super) async fn find_edge<C: GenericClient>(
    c: &C,
    edge_code: &str,
    lock: &str,
) -> Result<EdgeRow, ConfigError> {
    let sql = format!(
        "SELECT e.id, s.code, e.name, e.xmin::text
         FROM edges e JOIN sites s ON s.id = e.site_id
         WHERE e.edge_code = $1 ORDER BY e.id {lock}"
    );
    let rows = c.query(&sql, &[&edge_code]).await?;
    match rows.as_slice() {
        [] => Err(ConfigError::new(
            StatusCode::NOT_FOUND,
            "edge_not_found",
            format!("No existe el edge «{edge_code}»."),
        )),
        [row] => Ok(EdgeRow {
            id: row.get(0),
            site_code: row.get(1),
            name: row.get(2),
            revision: row.get(3),
        }),
        _ => Err(ConfigError::conflict(
            "ambiguous_edge",
            format!("El código de edge «{edge_code}» existe en más de un sitio. Debe ser único para poder configurarlo desde aquí."),
        )),
    }
}

// ---------------------------------------------------------------------------
// Cuerpos de las escrituras

/// `null` no equivale a omitir el campo: se rechaza salvo donde el tipo lo admite (`unit`).
fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewEdge {
    site_code: String,
    edge_code: String,
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EdgePatch {
    name: String,
    revision: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewConnection {
    code: String,
    name: String,
    driver_type: String,
    #[serde(default)]
    metadata_json: Map<String, Value>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewDevice {
    code: String,
    name: String,
    connection_code: String,
    #[serde(default)]
    metadata_json: Map<String, Value>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewTag {
    code: String,
    name: String,
    device_code: String,
    canonical: Option<String>,
    value_type: String,
    source: String,
    unit: Option<String>,
    #[serde(default)]
    metadata_json: Map<String, Value>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectionPatch {
    revision: String,
    #[serde(default, deserialize_with = "present")]
    name: Option<String>,
    #[serde(default, deserialize_with = "present")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    metadata_patch: Option<Map<String, Value>>,
    #[serde(default, deserialize_with = "present")]
    metadata_json: Option<Map<String, Value>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DevicePatch {
    revision: String,
    #[serde(default, deserialize_with = "present")]
    name: Option<String>,
    #[serde(default, deserialize_with = "present")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    connection_code: Option<String>,
    #[serde(default, deserialize_with = "present")]
    metadata_patch: Option<Map<String, Value>>,
    #[serde(default, deserialize_with = "present")]
    metadata_json: Option<Map<String, Value>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TagPatch {
    revision: String,
    #[serde(default, deserialize_with = "present")]
    name: Option<String>,
    #[serde(default, deserialize_with = "present")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    device_code: Option<String>,
    /// La base lo exige: `null` se responde como canonico invalido, no como campo mal escrito.
    #[serde(default, deserialize_with = "present")]
    canonical: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    value_type: Option<String>,
    #[serde(default, deserialize_with = "present")]
    source: Option<String>,
    #[serde(default, deserialize_with = "present")]
    unit: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    metadata_patch: Option<Map<String, Value>>,
    #[serde(default, deserialize_with = "present")]
    metadata_json: Option<Map<String, Value>>,
}

#[derive(Debug, Serialize)]
pub struct Written {
    code: String,
    revision: String,
}

/// RFC 7396: los objetos se combinan clave por clave, `null` elimina la clave y cualquier otro
/// valor reemplaza al anterior.
pub fn merge_patch(target: &mut Value, patch: &Value) {
    let Value::Object(patch) = patch else {
        *target = patch.clone();
        return;
    };
    if !target.is_object() {
        *target = Value::Object(Map::new());
    }
    if let Value::Object(target) = target {
        for (key, value) in patch {
            if value.is_null() {
                target.remove(key);
            } else {
                merge_patch(target.entry(key.clone()).or_insert(Value::Null), value);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Reglas

fn valid_code(code: &str) -> Result<String, ConfigError> {
    let code = code.trim();
    // Los codigos viajan en topicos MQTT y en rutas: ni `/`, `+`, `#` ni espacios.
    let valid = code.len() <= 100
        && code.starts_with(|c: char| c.is_ascii_alphanumeric())
        && code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c));
    if !valid {
        return Err(ConfigError::unprocessable(
            "invalid_code",
            "El código debe empezar con una letra o un número y usar solo letras sin acento, números, guion, guion bajo, punto o dos puntos (hasta 100 caracteres).",
        ));
    }
    Ok(code.to_string())
}

fn valid_name(name: &str) -> Result<String, ConfigError> {
    match name.trim() {
        "" => Err(ConfigError::unprocessable(
            "invalid_name",
            "El nombre no puede quedar vacío.",
        )),
        name => Ok(name.to_string()),
    }
}

fn valid_canonical(canonical: Option<String>) -> Result<String, ConfigError> {
    canonical
        .filter(|value| validate_canonical_tag_name(value).is_ok())
        .ok_or_else(|| {
            ConfigError::unprocessable(
                "invalid_canonical",
                "El código canónico debe tener seis partes separadas por puntos (SITIO.AREA.UNIDAD.EQUIPO.SEÑAL.ATRIBUTO), en mayúsculas, con letras sin acento, números o guion bajo. Largo de cada parte: sitio, área y unidad, de 2 a 12 caracteres; equipo, de 2 a 16; señal y atributo, de 2 a 8.",
            )
        })
}

fn check_revision(current: &str, sent: &str) -> Result<(), ConfigError> {
    if current == sent {
        return Ok(());
    }
    Err(ConfigError::conflict(
        "stale_revision",
        "Este elemento cambió después de que lo abrió. Actualice la página y vuelva a hacer el cambio.",
    ))
}

/// `None` es un equipo sin conexion.
fn check_editable(connection_driver: Option<&str>) -> Result<(), ConfigError> {
    if connection_driver.and_then(canonical_driver).is_some() {
        return Ok(());
    }
    Err(ConfigError::conflict(
        "read_only",
        "Es de solo lectura: no pertenece a una conexión con un driver que el agente soporte.",
    ))
}

fn check_never_published(published: bool) -> Result<(), ConfigError> {
    if !published {
        return Ok(());
    }
    Err(ConfigError::conflict(
        "already_published",
        "Ya fue publicado y no se puede borrar. Desactívelo: deja de enviarse al edge y conserva su historial.",
    ))
}

fn change_metadata(
    current: &mut Value,
    patch: Option<Map<String, Value>>,
    replacement: Option<Map<String, Value>>,
) -> Result<(), ConfigError> {
    match (patch, replacement) {
        (Some(_), Some(_)) => {
            return Err(ConfigError::unprocessable(
                "invalid_request",
                "Envíe metadata_patch o metadata_json, no ambos.",
            ))
        }
        (Some(patch), None) => merge_patch(current, &Value::Object(patch)),
        (None, Some(new)) => *current = Value::Object(new),
        (None, None) => {}
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Escrituras

/// Conexion propia para una escritura o una revision: el cliente compartido de `ApiState` no admite
/// transacciones.
pub async fn connect_writer(state: &ApiState) -> Result<Client, ConfigError> {
    let dsn = state.config.dsn.as_deref().ok_or_else(ConfigError::internal)?;
    connect_read_client(dsn).await.map_err(|e| {
        error!("config: could not open a dedicated connection: {}", e);
        ConfigError::internal()
    })
}

/// Los limites evitan que una edicion quede esperando, y reteniendo bloqueos, detras de otra
/// sesion.
///
/// Las filas se bloquean con `FOR NO KEY UPDATE`: serializa a los editores entre si, pero no
/// frena a la ingesta, cuyas claves foraneas toman `FOR KEY SHARE` sobre edges, equipos y tags.
async fn begin_transaction(client: &mut Client) -> Result<Transaction<'_>, ConfigError> {
    let tx = client.transaction().await?;
    tx.batch_execute("SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '15s'")
        .await?;
    Ok(tx)
}

/// Una escritura en curso, con el edge bloqueado y su version base asegurada. Si no llega a
/// `finish`, la transaccion se deshace completa.
struct Edit<'a> {
    tx: Transaction<'a>,
    edge: EdgeRow,
    edge_code: &'a str,
    operator: &'a str,
}

impl<'a> Edit<'a> {
    async fn begin(
        client: &'a mut Client,
        edge_code: &'a str,
        operator: &'a str,
    ) -> Result<Self, ConfigError> {
        let tx = begin_transaction(client).await?;
        let edge = find_edge(&tx, edge_code, "FOR NO KEY UPDATE OF e").await?;
        ensure_baseline(&tx, edge.id, edge_code, operator).await?;
        Ok(Self {
            tx,
            edge,
            edge_code,
            operator,
        })
    }

    async fn finish(
        self,
        action: &str,
        kind: &str,
        code: &str,
        before: Option<Value>,
        after: Option<Value>,
    ) -> Result<(), ConfigError> {
        self.tx
            .execute(
                "INSERT INTO config_audit_events
                 (edge_id, operator, action, entity_kind, entity_code, before_json, after_json)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)",
                &[&self.edge.id, &self.operator, &action, &kind, &code, &before, &after],
            )
            .await?;
        self.tx.commit().await?;
        Ok(())
    }

    async fn connection(&self, code: &str) -> Result<ConnectionRow, ConfigError> {
        let row = self
            .tx
            .query_opt(
                "SELECT id, xmin::text, name, driver_type, enabled, metadata_json
                 FROM connections WHERE edge_id = $1 AND connection_code = $2
                 FOR NO KEY UPDATE",
                &[&self.edge.id, &code],
            )
            .await?
            .ok_or_else(|| not_found("la conexión", code))?;
        Ok(ConnectionRow {
            id: row.get(0),
            revision: row.get(1),
            name: row.get(2),
            driver_type: row.get(3),
            enabled: row.get(4),
            metadata: row.get(5),
        })
    }

    async fn device(&self, code: &str) -> Result<DeviceRow, ConfigError> {
        let row = self
            .tx
            .query_opt(
                "SELECT d.id, d.xmin::text, d.name, d.driver_type, d.enabled, d.metadata_json,
                        d.connection_id, c.connection_code, c.driver_type
                 FROM devices d
                 LEFT JOIN connections c ON c.id = d.connection_id AND c.edge_id = d.edge_id
                 WHERE d.edge_id = $1 AND d.device_code = $2
                 FOR NO KEY UPDATE OF d",
                &[&self.edge.id, &code],
            )
            .await?
            .ok_or_else(|| not_found("el equipo", code))?;
        Ok(DeviceRow {
            id: row.get(0),
            revision: row.get(1),
            name: row.get(2),
            driver_type: row.get(3),
            enabled: row.get(4),
            metadata: row.get(5),
            connection_id: row.get(6),
            connection_code: row.get(7),
            connection_driver: row.get(8),
        })
    }

    async fn tag(&self, code: &str) -> Result<TagRow, ConfigError> {
        let rows = self
            .tx
            .query(
                "SELECT t.id, t.xmin::text, t.name, t.tag_code_canonical, t.value_type, t.source,
                        t.unit, t.metadata_json, t.device_id, d.device_code, c.driver_type
                 FROM tags t
                 JOIN devices d ON d.id = t.device_id
                 LEFT JOIN connections c ON c.id = d.connection_id AND c.edge_id = d.edge_id
                 WHERE d.edge_id = $1 AND t.tag_code = $2
                 FOR NO KEY UPDATE OF t",
                &[&self.edge.id, &code],
            )
            .await?;
        let row = match rows.as_slice() {
            [] => return Err(not_found("el tag", code)),
            [row] => row,
            // La base solo lo exige unico por equipo: puede haber repetidos cargados por SQL.
            _ => {
                return Err(ConfigError::conflict(
                    "ambiguous_code",
                    format!("El código de tag «{code}» está repetido en varios equipos de este edge."),
                ))
            }
        };
        Ok(TagRow {
            id: row.get(0),
            revision: row.get(1),
            name: row.get(2),
            canonical: row.get(3),
            value_type: row.get(4),
            source: row.get(5),
            unit: row.get(6),
            metadata: row.get(7),
            device_id: row.get(8),
            device_code: row.get(9),
            connection_driver: row.get(10),
        })
    }

    /// La conexion donde se crea o a la que se mueve un equipo.
    async fn target_connection(&self, code: &str) -> Result<ConnectionRow, ConfigError> {
        let target = self.connection(code).await.map_err(|e| {
            missing_reference(e, "unknown_connection", "No existe esa conexión en este edge.")
        })?;
        check_editable(Some(&target.driver_type))?;
        Ok(target)
    }

    /// El equipo donde se crea o al que se mueve un tag.
    async fn target_device(&self, code: &str) -> Result<DeviceRow, ConfigError> {
        let target = self.device(code).await.map_err(|e| {
            missing_reference(e, "unknown_device", "No existe ese equipo en este edge.")
        })?;
        check_editable(target.connection_driver.as_deref())?;
        Ok(target)
    }

    async fn ever_published(&self) -> Result<PublishedCodes, ConfigError> {
        Ok(published_codes(&self.tx, self.edge.id, self.edge_code)
            .await?
            .ever)
    }
}

fn not_found(what: &str, code: &str) -> ConfigError {
    ConfigError::new(
        StatusCode::NOT_FOUND,
        "not_found",
        format!("No se encontró {what} «{code}» en este edge."),
    )
}

fn missing_reference(e: ConfigError, code: &'static str, message: &str) -> ConfigError {
    if e.status == StatusCode::NOT_FOUND {
        ConfigError::unprocessable(code, message)
    } else {
        e
    }
}

struct ConnectionRow {
    id: i64,
    revision: String,
    name: String,
    driver_type: String,
    enabled: bool,
    metadata: Value,
}

impl ConnectionRow {
    fn audit(&self) -> Value {
        json!({"name": self.name, "driver_type": self.driver_type, "enabled": self.enabled,
               "metadata_json": self.metadata})
    }
}

struct DeviceRow {
    id: i64,
    revision: String,
    name: String,
    driver_type: String,
    enabled: bool,
    metadata: Value,
    connection_id: Option<i64>,
    connection_code: Option<String>,
    connection_driver: Option<String>,
}

impl DeviceRow {
    fn audit(&self) -> Value {
        json!({"name": self.name, "connection_code": self.connection_code,
               "enabled": self.enabled, "metadata_json": self.metadata})
    }
}

struct TagRow {
    id: i64,
    revision: String,
    name: String,
    canonical: String,
    value_type: String,
    source: String,
    unit: Option<String>,
    metadata: Value,
    device_id: i64,
    device_code: String,
    connection_driver: Option<String>,
}

impl TagRow {
    fn audit(&self) -> Value {
        json!({"name": self.name, "device_code": self.device_code, "canonical": self.canonical,
               "value_type": self.value_type, "source": self.source, "unit": self.unit,
               "metadata_json": self.metadata})
    }
}

/// Debe llamarse dentro de la transaccion que inserta el codigo.
async fn check_unique_code(
    tx: &Transaction<'_>,
    exists_sql: &str,
    code: &str,
) -> Result<(), ConfigError> {
    tx.execute("SELECT pg_advisory_xact_lock($1)", &[&UNIQUE_CODES_LOCK])
        .await?;
    if tx.query_one(exists_sql, &[&code]).await?.get(0) {
        return Err(ConfigError::conflict(
            "duplicate_code",
            format!("El código «{code}» ya está en uso en el sistema. Elija otro."),
        ));
    }
    Ok(())
}

pub async fn create_edge(
    client: &mut Client,
    operator: &str,
    new: NewEdge,
) -> Result<Written, ConfigError> {
    let code = valid_code(&new.edge_code)?;
    let name = valid_name(&new.name)?;
    let tx = begin_transaction(client).await?;
    check_unique_code(
        &tx,
        "SELECT EXISTS (SELECT 1 FROM edges WHERE edge_code = $1)",
        &code,
    )
    .await?;
    let row = tx
        .query_opt(
            "INSERT INTO edges (site_id, edge_code, name)
             SELECT id, $2, $3 FROM sites WHERE code = $1
             RETURNING id, xmin::text",
            &[&new.site_code, &code, &name],
        )
        .await?
        .ok_or_else(|| ConfigError::unprocessable("unknown_site", "No existe ese sitio."))?;
    let edge = EdgeRow {
        id: row.get(0),
        site_code: new.site_code,
        name,
        revision: row.get(1),
    };
    ensure_baseline(&tx, edge.id, &code, operator).await?;
    let revision = edge.revision.clone();
    let after = json!({"site_code": edge.site_code, "name": edge.name});
    Edit {
        tx,
        edge,
        edge_code: &code,
        operator,
    }
    .finish("create", "edge", &code, None, Some(after))
    .await?;
    Ok(Written { code, revision })
}

pub async fn update_edge(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    patch: EdgePatch,
) -> Result<Written, ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    check_revision(&edit.edge.revision, &patch.revision)?;
    let name = valid_name(&patch.name)?;
    let revision = edit
        .tx
        .query_one(
            "UPDATE edges SET name = $2, updated_at = NOW() WHERE id = $1 RETURNING xmin::text",
            &[&edit.edge.id, &name],
        )
        .await?
        .get(0);
    let before = json!({"name": edit.edge.name});
    edit.finish("update", "edge", edge_code, Some(before), Some(json!({"name": name})))
        .await?;
    Ok(Written {
        code: edge_code.to_string(),
        revision,
    })
}

pub async fn create_connection(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    new: NewConnection,
) -> Result<Written, ConfigError> {
    let code = valid_code(&new.code)?;
    let name = valid_name(&new.name)?;
    // El agente distingue mayusculas en el nombre del driver.
    let driver_type = canonical_driver(&new.driver_type).ok_or_else(|| {
        ConfigError::unprocessable("invalid_driver", "El agente no soporta ese driver.")
    })?;
    let metadata = Value::Object(new.metadata_json);
    let edit = Edit::begin(client, edge_code, operator).await?;
    let row = edit
        .tx
        .query_one(
            "INSERT INTO connections (edge_id, connection_code, name, driver_type, metadata_json)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, xmin::text",
            &[&edit.edge.id, &code, &name, &driver_type, &metadata],
        )
        .await?;
    let row = ConnectionRow {
        id: row.get(0),
        revision: row.get(1),
        name,
        driver_type: driver_type.to_string(),
        enabled: true,
        metadata,
    };
    edit.finish("create", "connection", &code, None, Some(row.audit()))
        .await?;
    Ok(Written {
        code,
        revision: row.revision,
    })
}

pub async fn update_connection(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    code: &str,
    patch: ConnectionPatch,
) -> Result<Written, ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    let mut row = edit.connection(code).await?;
    check_editable(Some(&row.driver_type))?;
    check_revision(&row.revision, &patch.revision)?;
    let before = row.audit();
    if let Some(name) = patch.name {
        row.name = valid_name(&name)?;
    }
    row.enabled = patch.enabled.unwrap_or(row.enabled);
    change_metadata(&mut row.metadata, patch.metadata_patch, patch.metadata_json)?;
    let revision = edit
        .tx
        .query_one(
            "UPDATE connections
             SET name = $2, enabled = $3, metadata_json = $4, updated_at = NOW()
             WHERE id = $1 RETURNING xmin::text",
            &[&row.id, &row.name, &row.enabled, &row.metadata],
        )
        .await?
        .get(0);
    edit.finish("update", "connection", code, Some(before), Some(row.audit()))
        .await?;
    Ok(Written {
        code: code.to_string(),
        revision,
    })
}

pub async fn delete_connection(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    code: &str,
    revision: &str,
) -> Result<(), ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    let row = edit.connection(code).await?;
    check_editable(Some(&row.driver_type))?;
    check_revision(&row.revision, revision)?;
    check_never_published(edit.ever_published().await?.connections.contains(code))?;
    edit.tx
        .execute("DELETE FROM connections WHERE id = $1", &[&row.id])
        .await?;
    edit.finish("delete", "connection", code, Some(row.audit()), None)
        .await
}

pub async fn create_device(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    new: NewDevice,
) -> Result<Written, ConfigError> {
    let code = valid_code(&new.code)?;
    let name = valid_name(&new.name)?;
    let metadata = Value::Object(new.metadata_json);
    let edit = Edit::begin(client, edge_code, operator).await?;
    let connection = edit.target_connection(&new.connection_code).await?;
    let row = edit
        .tx
        .query_one(
            "INSERT INTO devices
             (edge_id, connection_id, device_code, name, driver_type, metadata_json)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id, xmin::text",
            &[&edit.edge.id, &connection.id, &code, &name, &connection.driver_type, &metadata],
        )
        .await?;
    let row = DeviceRow {
        id: row.get(0),
        revision: row.get(1),
        name,
        driver_type: connection.driver_type.clone(),
        enabled: true,
        metadata,
        connection_id: Some(connection.id),
        connection_code: Some(new.connection_code),
        connection_driver: Some(connection.driver_type),
    };
    edit.finish("create", "device", &code, None, Some(row.audit()))
        .await?;
    Ok(Written {
        code,
        revision: row.revision,
    })
}

pub async fn update_device(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    code: &str,
    patch: DevicePatch,
) -> Result<Written, ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    let mut row = edit.device(code).await?;
    check_editable(row.connection_driver.as_deref())?;
    check_revision(&row.revision, &patch.revision)?;
    let before = row.audit();
    if let Some(connection_code) = patch.connection_code {
        let target = edit.target_connection(&connection_code).await?;
        row.connection_id = Some(target.id);
        row.connection_code = Some(connection_code);
        row.driver_type = target.driver_type;
    }
    if let Some(name) = patch.name {
        row.name = valid_name(&name)?;
    }
    row.enabled = patch.enabled.unwrap_or(row.enabled);
    change_metadata(&mut row.metadata, patch.metadata_patch, patch.metadata_json)?;
    let revision = edit
        .tx
        .query_one(
            "UPDATE devices
             SET name = $2, enabled = $3, metadata_json = $4, connection_id = $5, driver_type = $6
             WHERE id = $1 RETURNING xmin::text",
            &[
                &row.id,
                &row.name,
                &row.enabled,
                &row.metadata,
                &row.connection_id,
                &row.driver_type,
            ],
        )
        .await?
        .get(0);
    edit.finish("update", "device", code, Some(before), Some(row.audit()))
        .await?;
    Ok(Written {
        code: code.to_string(),
        revision,
    })
}

pub async fn delete_device(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    code: &str,
    revision: &str,
) -> Result<(), ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    let row = edit.device(code).await?;
    check_editable(row.connection_driver.as_deref())?;
    check_revision(&row.revision, revision)?;
    check_never_published(edit.ever_published().await?.devices.contains(code))?;
    edit.tx
        .execute("DELETE FROM devices WHERE id = $1", &[&row.id])
        .await?;
    edit.finish("delete", "device", code, Some(row.audit()), None)
        .await
}

pub async fn create_tag(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    new: NewTag,
) -> Result<Written, ConfigError> {
    let code = valid_code(&new.code)?;
    let name = valid_name(&new.name)?;
    let canonical = valid_canonical(new.canonical)?;
    let metadata = Value::Object(new.metadata_json);
    let edit = Edit::begin(client, edge_code, operator).await?;
    let device = edit.target_device(&new.device_code).await?;
    check_unique_code(
        &edit.tx,
        "SELECT EXISTS (SELECT 1 FROM tags WHERE tag_code = $1)",
        &code,
    )
    .await?;
    let row = edit
        .tx
        .query_one(
            "INSERT INTO tags (device_id, tag_code, name, display_name, tag_code_canonical,
                               value_type, source, unit, metadata_json)
             VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8)
             RETURNING id, xmin::text",
            &[
                &device.id,
                &code,
                &name,
                &canonical,
                &new.value_type,
                &new.source,
                &new.unit,
                &metadata,
            ],
        )
        .await?;
    let row = TagRow {
        id: row.get(0),
        revision: row.get(1),
        name,
        canonical,
        value_type: new.value_type,
        source: new.source,
        unit: new.unit,
        metadata,
        device_id: device.id,
        device_code: new.device_code,
        connection_driver: device.connection_driver,
    };
    edit.finish("create", "tag", &code, None, Some(row.audit()))
        .await?;
    Ok(Written {
        code,
        revision: row.revision,
    })
}

pub async fn update_tag(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    code: &str,
    patch: TagPatch,
) -> Result<Written, ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    let mut row = edit.tag(code).await?;
    check_editable(row.connection_driver.as_deref())?;
    check_revision(&row.revision, &patch.revision)?;
    let before = row.audit();
    if let Some(device_code) = patch.device_code {
        row.device_id = edit.target_device(&device_code).await?.id;
        row.device_code = device_code;
    }
    if let Some(name) = patch.name {
        row.name = valid_name(&name)?;
    }
    if let Some(canonical) = patch.canonical {
        row.canonical = valid_canonical(canonical)?;
    }
    row.value_type = patch.value_type.unwrap_or(row.value_type);
    row.source = patch.source.unwrap_or(row.source);
    row.unit = patch.unit.unwrap_or(row.unit);

    // `enabled` se expone aparte aunque se guarde en los metadatos: reemplazarlos sin
    // mencionarlo no debe reactivar un tag desactivado.
    let previous_enabled = row.metadata.get("enabled").cloned();
    let replaced = patch.metadata_json.is_some();
    change_metadata(&mut row.metadata, patch.metadata_patch, patch.metadata_json)?;
    if replaced && row.metadata.get("enabled").is_none() {
        if let Some(previous) = previous_enabled {
            row.metadata["enabled"] = previous;
        }
    }
    if let Some(enabled) = patch.enabled {
        // Sin cambio efectivo no se agrega la clave: apareceria como una diferencia a publicar.
        if tag_enabled(&row.metadata) != enabled {
            merge_patch(&mut row.metadata, &json!({"enabled": enabled}));
        }
    }

    let revision = edit
        .tx
        .query_one(
            "UPDATE tags
             SET name = $2,
                 display_name = CASE WHEN display_name = name THEN $2 ELSE display_name END,
                 tag_code_canonical = $3, value_type = $4, source = $5, unit = $6,
                 metadata_json = $7, device_id = $8
             WHERE id = $1 RETURNING xmin::text",
            &[
                &row.id,
                &row.name,
                &row.canonical,
                &row.value_type,
                &row.source,
                &row.unit,
                &row.metadata,
                &row.device_id,
            ],
        )
        .await?
        .get(0);
    edit.finish("update", "tag", code, Some(before), Some(row.audit()))
        .await?;
    Ok(Written {
        code: code.to_string(),
        revision,
    })
}

pub async fn delete_tag(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    code: &str,
    revision: &str,
) -> Result<(), ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    let row = edit.tag(code).await?;
    check_editable(row.connection_driver.as_deref())?;
    check_revision(&row.revision, revision)?;
    check_never_published(edit.ever_published().await?.tags.contains(code))?;
    edit.tx
        .execute("DELETE FROM tags WHERE id = $1", &[&row.id])
        .await?;
    edit.finish("delete", "tag", code, Some(row.audit()), None)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Casos del apendice A de la RFC 7396.
    #[test]
    fn merge_patch_sigue_la_rfc_7396() {
        for (target, patch, expected) in [
            (json!({"a":"b"}), json!({"a":"c"}), json!({"a":"c"})),
            (json!({"a":"b"}), json!({"b":"c"}), json!({"a":"b","b":"c"})),
            (json!({"a":"b","b":"c"}), json!({"a":null}), json!({"b":"c"})),
            (json!({"a":["b"]}), json!({"a":"c"}), json!({"a":"c"})),
            (json!({"a":"c"}), json!({"a":["b"]}), json!({"a":["b"]})),
            (
                json!({"a":{"b":"c"}}),
                json!({"a":{"b":"d","c":null}}),
                json!({"a":{"b":"d"}}),
            ),
            (json!({"a":"foo"}), json!(null), json!(null)),
            (json!([1, 2]), json!({"a":"b","c":null}), json!({"a":"b"})),
            (
                json!({}),
                json!({"a":{"bb":{"ccc":null}}}),
                json!({"a":{"bb":{}}}),
            ),
        ] {
            let mut got = target.clone();
            merge_patch(&mut got, &patch);
            assert_eq!(got, expected, "{target} + {patch}");
        }
    }
}
