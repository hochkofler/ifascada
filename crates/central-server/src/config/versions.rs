use super::catalog_copy::read_catalog;
use super::{build_payload, payload_hash, ConfigError, PayloadMode};
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use std::collections::HashSet;
use tokio_postgres::{GenericClient, Transaction};
use tracing::error;

/// Payload de un edge sin conexiones: la version base no debe caer en el archivo de ejemplo.
pub(super) const EMPTY_PAYLOAD: &str = r#"{"automations":[],"connections":[]}"#;

#[derive(Debug, Clone)]
pub struct ConfigVersion {
    pub version: i32,
    pub kind: String,
    pub payload_json: String,
    pub config_hash: String,
    pub author: String,
    pub comment: Option<String>,
    pub restart_request_id: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// La version publicada vigente del edge, si tiene alguna.
pub async fn latest_version<C: GenericClient>(
    c: &C,
    edge_code: &str,
) -> Result<Option<ConfigVersion>, tokio_postgres::Error> {
    let row = c
        .query_opt(
            "SELECT v.version, v.kind, v.payload_json, v.config_hash, v.author, v.comment,
                    v.restart_request_id, v.created_at
             FROM edge_config_versions v
             JOIN edges e ON e.id = v.edge_id
             WHERE e.edge_code = $1
             ORDER BY v.version DESC, v.id DESC
             LIMIT 1",
            &[&edge_code],
        )
        .await?;
    Ok(row.map(|row| ConfigVersion {
        version: row.get(0),
        kind: row.get(1),
        payload_json: row.get(2),
        config_hash: row.get(3),
        author: row.get(4),
        comment: row.get(5),
        restart_request_id: row.get(6),
        created_at: row.get(7),
    }))
}

/// Codigos presentes en uno o mas payloads.
#[derive(Debug, Clone, Default)]
pub(super) struct PublishedCodes {
    pub connections: HashSet<String>,
    pub devices: HashSet<String>,
    pub tags: HashSet<String>,
}

impl PublishedCodes {
    /// `None` si el payload no se entiende: contarlo como vacio permitiria borrar lo publicado.
    fn add(&mut self, payload_json: &str) -> Option<()> {
        let payload: Value = serde_json::from_str(payload_json).ok()?;
        let list = |v: &Value, key: &str| v[key].as_array().cloned().unwrap_or_default();
        let text = |v: &Value| v.as_str().map(str::to_string);
        for connection in payload["connections"].as_array()? {
            self.connections.extend(text(&connection["id"]));
            // Un equipo solo figura en el payload por sus tags o por su numero de esclavo.
            if let Some(units) = connection["transport"]["device_unit_map"].as_object() {
                self.devices.extend(units.keys().cloned());
            }
            for tag in list(connection, "tags") {
                self.tags.extend(text(&tag["id"]));
                self.devices.extend(text(&tag["device_id"]));
            }
        }
        Some(())
    }
}

pub(super) struct Publication {
    /// Lo que contiene la version vigente.
    pub current: PublishedCodes,
    /// Lo que estuvo en alguna version.
    pub ever: PublishedCodes,
}

/// Sin versiones, lo publicado es lo que el edge recibe hoy: el catalogo completo.
pub(super) async fn published_codes<C: GenericClient>(
    c: &C,
    edge_id: i64,
    edge_code: &str,
) -> Result<Publication, ConfigError> {
    let sql = "SELECT version, payload_json FROM edge_config_versions
               WHERE edge_id = $1 ORDER BY version DESC";
    // Con su version; `None` es el payload de un edge que todavia no tiene ninguna.
    let mut payloads: Vec<(Option<i32>, String)> = Vec::new();
    let mut versions = c.query(sql, &[&edge_id]).await?;
    if versions.is_empty() {
        let legacy = build_payload(c, edge_code, PayloadMode::Legacy).await?;
        payloads.extend(legacy.map(|payload| (None, payload)));
        // Si entretanto alguien hizo la primera edicion, ese payload ya es el borrador.
        versions = c.query(sql, &[&edge_id]).await?;
    }
    if !versions.is_empty() {
        payloads = versions.iter().map(|row| (Some(row.get(0)), row.get(1))).collect();
    }

    let mut publication = Publication {
        current: PublishedCodes::default(),
        ever: PublishedCodes::default(),
    };
    for (i, (version, payload)) in payloads.iter().enumerate() {
        // La primera es la vigente.
        if i == 0 {
            publication.current.add(payload);
        }
        publication.ever.add(payload).ok_or_else(|| {
            error!("config: unreadable payload, edge={} version={:?}", edge_code, version);
            ConfigError::internal()
        })?;
    }
    Ok(publication)
}

/// Guarda la configuracion vigente como version 1 si el edge todavia no tiene ninguna.
/// Debe llamarse antes de la primera edicion del catalogo. `true` si la creo esta llamada.
pub async fn ensure_baseline(
    tx: &Transaction<'_>,
    edge_id: i64,
    edge_code: &str,
    author: &str,
) -> Result<bool, tokio_postgres::Error> {
    let has_versions: bool = tx
        .query_one(
            "SELECT EXISTS (SELECT 1 FROM edge_config_versions WHERE edge_id = $1)",
            &[&edge_id],
        )
        .await?
        .get(0);
    if has_versions {
        return Ok(false);
    }

    let payload_json = build_payload(tx, edge_code, PayloadMode::Legacy)
        .await?
        .unwrap_or_else(|| EMPTY_PAYLOAD.to_string());
    let catalog = json!(read_catalog(tx, edge_id).await?);
    // Si otra transaccion crea la version 1 a la vez, el indice unico deja solo la primera.
    let created = tx.execute(
        "INSERT INTO edge_config_versions (edge_id, version, kind, payload_json, config_hash, author,
                                           catalog_json)
         VALUES ($1, 1, 'baseline', $2, $3, $4, $5)
         ON CONFLICT (edge_id, version) DO NOTHING",
        &[
            &edge_id,
            &payload_json,
            &payload_hash(&payload_json),
            &author,
            &catalog,
        ],
    )
    .await?;
    Ok(created == 1)
}
