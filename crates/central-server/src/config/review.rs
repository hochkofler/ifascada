//! Revision de un borrador antes de publicarlo: que cambia y que lo impide.

use super::validate::{invalid_slave, simulated_connections, valid_slave};
use super::versions::{latest_version, EMPTY_PAYLOAD};
use super::{
    build_payload, diff_payload, payload_hash, validate_payload, ConfigChange, ConfigError,
    ConfigIssue, PayloadMode,
};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use tokio_postgres::GenericClient;
use tracing::error;

#[derive(Debug, Serialize)]
pub struct ConfigReview {
    pub draft_hash: String,
    /// Los bytes revisados: publicar guarda estos y no los que armaria otra lectura.
    #[serde(skip)]
    pub(super) draft_json: String,
    /// `None` si el edge no tiene versiones: se compara con lo que recibe hoy.
    pub base_version: Option<i32>,
    pub changes: Vec<ConfigChange>,
    pub issues: Vec<ConfigIssue>,
    /// Conexiones que informarian pesos simulados. No impide publicar: quien publica lo confirma.
    pub simulated: Vec<String>,
}

/// Hace varias consultas: `c` debe ser una transaccion con una sola instantanea, o que tenga el
/// edge bloqueado, para que el hash corresponda a los cambios y avisos informados.
pub(super) async fn review_draft<C: GenericClient>(
    c: &C,
    edge_id: i64,
    edge_code: &str,
) -> Result<ConfigReview, ConfigError> {
    let published = latest_version(c, edge_code).await?;
    let base_version = published.as_ref().map(|version| version.version);
    let published = match published {
        Some(version) => version.payload_json,
        None => payload_or_empty(c, edge_code, PayloadMode::Legacy).await?,
    };
    let draft_json = payload_or_empty(c, edge_code, PayloadMode::Draft).await?;
    let published = parse(&published, edge_code, base_version)?;
    let mut draft = parse(&draft_json, edge_code, None)?;

    let changes = diff_payload(&published, &draft);
    remove_default_ports(c, edge_id, &mut draft).await?;
    let mut issues = validate_payload(&draft);
    add_dropped_slaves(c, edge_id, &mut issues).await?;
    Ok(ConfigReview {
        draft_hash: payload_hash(&draft_json),
        draft_json,
        base_version,
        changes,
        issues,
        simulated: simulated_connections(&draft),
    })
}

pub(super) async fn payload_or_empty<C: GenericClient>(
    c: &C,
    edge_code: &str,
    mode: PayloadMode,
) -> Result<String, ConfigError> {
    let payload = build_payload(c, edge_code, mode).await?;
    Ok(payload.unwrap_or_else(|| EMPTY_PAYLOAD.to_string()))
}

/// Un payload que no se entiende es un error: tomarlo por vacio mostraria todo como alta.
pub(super) fn parse(
    payload: &str,
    edge_code: &str,
    version: Option<i32>,
) -> Result<Value, ConfigError> {
    serde_json::from_str::<Value>(payload)
        .ok()
        .filter(|payload| payload["connections"].is_array())
        .ok_or_else(|| {
            error!(
                "config: unreadable payload, edge={} version={:?}",
                edge_code, version
            );
            ConfigError::internal()
        })
}

/// `payload.rs` completa COM10 cuando un bus ModbusRTU no tiene puerto en el catalogo. Se lo quita
/// de la copia a validar para que la falta se note y no choque con quien si usa COM10.
async fn remove_default_ports<C: GenericClient>(
    c: &C,
    edge_id: i64,
    draft: &mut Value,
) -> Result<(), ConfigError> {
    let rows = c
        .query(
            "SELECT connection_code FROM connections
             WHERE edge_id = $1 AND lower(driver_type) = 'modbusrtu'
               AND metadata_json #> '{transport,serial}' IS NULL
               AND metadata_json #> '{serial}' IS NULL
               AND metadata_json #> '{protocol,serial}' IS NULL",
            &[&edge_id],
        )
        .await?;
    let without_port: HashSet<String> = rows.iter().map(|row| row.get(0)).collect();
    for connection in draft["connections"].as_array_mut().into_iter().flatten() {
        if connection["id"]
            .as_str()
            .is_some_and(|code| without_port.contains(code))
        {
            connection["transport"]["serial"] = Value::Null;
        }
    }
    Ok(())
}

/// `payload.rs` descarta un numero de esclavo que no es un entero de 0 a 255. Si la conexion tiene
/// `unit_id`, el agente leeria ese otro esclavo como si fuera el equipo. Un `null` equivale a no
/// haber puesto numero.
async fn add_dropped_slaves<C: GenericClient>(
    c: &C,
    edge_id: i64,
    issues: &mut Vec<ConfigIssue>,
) -> Result<(), ConfigError> {
    let rows = c
        .query(
            "SELECT d.device_code, d.metadata_json #> '{modbus,slave_id}'
             FROM devices d
             JOIN connections c ON c.id = d.connection_id
             WHERE c.edge_id = $1 AND c.enabled AND d.enabled
               AND lower(btrim(c.driver_type)) = 'modbusrtu'
               AND jsonb_typeof(d.metadata_json #> '{modbus,slave_id}') <> 'null'
             ORDER BY d.id",
            &[&edge_id],
        )
        .await?;
    for row in &rows {
        let (device, slave): (String, Value) = (row.get(0), row.get(1));
        let issue = invalid_slave(&device);
        if !valid_slave(&slave) && !issues.contains(&issue) {
            issues.push(issue);
        }
    }
    Ok(())
}
