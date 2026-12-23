//! Lectura del catalogo: el arbol que muestra el panel y la revision del borrador.

use super::catalog::find_edge;
use super::history::{self, RollbackPreview, VersionChanges};
use super::payload::{canonical_driver, tag_enabled};
use super::review::{parse, review_draft, ConfigReview};
use super::versions::{published_codes, PublishedCodes};
use super::{apply_state, ApplyInput, ApplyState, ConfigError, OrderInfo, PublishedInfo};
use crate::api::default_edge_stale_after_secs;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use tokio_postgres::{Client, IsolationLevel, Row, Transaction};

#[derive(Debug, Serialize)]
pub struct EdgeTree {
    edge: EdgeSummary,
    connections: Vec<ConnectionNode>,
    /// Equipos sin conexion: el edge no los recibe, asi que son de solo lectura.
    orphan_devices: Vec<DeviceNode>,
}

#[derive(Debug, Serialize)]
pub struct EdgeSummary {
    site_code: String,
    edge_code: String,
    name: String,
    revision: String,
    last_seen_at: Option<DateTime<Utc>>,
    online: bool,
    published_version: Option<i32>,
    pending_changes: usize,
    apply_state: ApplyState,
    /// `config_hash` del ultimo latido: el del payload con que arranco el agente.
    reported_hash: Option<String>,
    agent_version: Option<String>,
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

/// Varias consultas sobre una sola instantanea: una edicion o publicacion a mitad de la lectura no
/// mezcla datos de antes y de despues.
async fn begin_read(c: &mut Client) -> Result<Transaction<'_>, ConfigError> {
    let tx = c
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    Ok(tx)
}

/// Que se publicaria ahora y que lo impide. No escribe: ni siquiera la version base.
pub async fn read_review(c: &mut Client, edge_code: &str) -> Result<ConfigReview, ConfigError> {
    let tx = begin_read(c).await?;
    let edge = find_edge(&tx, edge_code, "").await?;
    review_draft(&tx, edge.id, edge_code).await
}

pub async fn read_version_changes(
    c: &mut Client,
    edge_code: &str,
    version: i32,
) -> Result<VersionChanges, ConfigError> {
    let tx = begin_read(c).await?;
    let edge = find_edge(&tx, edge_code, "").await?;
    history::version_changes(&tx, edge.id, edge_code, version).await
}

pub async fn read_rollback_preview(
    c: &mut Client,
    edge_code: &str,
    version: i32,
) -> Result<RollbackPreview, ConfigError> {
    let tx = begin_read(c).await?;
    let edge = find_edge(&tx, edge_code, "").await?;
    history::rollback_preview(&tx, edge.id, edge_code, version).await
}

/// Todos los edges, incluidos los que nunca reportaron.
pub async fn read_edges(c: &mut Client) -> Result<Vec<EdgeSummary>, ConfigError> {
    let tx = begin_read(c).await?;
    read_summaries(&tx, None).await
}

/// Los resumenes de todos los edges, o de uno.
async fn read_summaries(
    c: &Transaction<'_>,
    edge_id: Option<i64>,
) -> Result<Vec<EdgeSummary>, ConfigError> {
    let rows = c
        .query(
            "SELECT e.id, s.code, e.edge_code, e.name, e.xmin::text, st.last_seen_at,
                    st.last_seen_at IS NOT NULL
                        AND EXTRACT(EPOCH FROM (NOW() - st.last_seen_at))::bigint <= $2,
                    v.version, v.config_hash, v.kind = 'baseline', v.created_at,
                    o.id IS NOT NULL, o.delivered_at, o.completed_at,
                    h.payload_json->>'config_hash', h.payload_json->>'agent_version', h.ts, NOW(),
                    v.payload_json
             FROM edges e
             JOIN sites s ON s.id = e.site_id
             LEFT JOIN edge_current_state st ON st.edge_id = e.id
             LEFT JOIN LATERAL (
                 SELECT version, config_hash, kind, created_at, restart_request_id,
                        payload_json
                 FROM edge_config_versions WHERE edge_id = e.id
                 ORDER BY version DESC LIMIT 1
             ) v ON TRUE
             LEFT JOIN edge_control_command o
                    ON o.edge_code = e.edge_code AND o.request_id = v.restart_request_id
             LEFT JOIN LATERAL (
                 SELECT payload_json, ts FROM edge_health_events
                 WHERE edge_id = e.id AND ts <= NOW()
                 ORDER BY ts DESC LIMIT 1
             ) h ON TRUE
             WHERE $1::bigint IS NULL OR e.id = $1
             ORDER BY s.code, e.edge_code",
            &[&edge_id, &default_edge_stale_after_secs()],
        )
        .await?;
    let mut edges = Vec::with_capacity(rows.len());
    for row in &rows {
        let edge_code: String = row.get(2);
        let published_version: Option<i32> = row.get(7);
        let online: bool = row.get(6);
        let reported_hash: Option<String> = row.get(14);
        let state = apply_state(&ApplyInput {
            published: published_version.map(|_| PublishedInfo {
                hash: row.get(8),
                is_baseline: row.get(9),
                created_at: row.get(10),
            }),
            order: row.get::<_, bool>(11).then(|| OrderInfo {
                delivered_at: row.get(12),
                completed_at: row.get(13),
            }),
            reported_hash: reported_hash.clone(),
            last_health_at: row.get(16),
            edge_online: online,
            now: row.get(17),
        });
        // Una version danada no debe ocultar a los demas edges: queda en el log, y abrir o publicar
        // ese edge responde con error.
        let published_json: Option<String> = row.get(18);
        let readable = published_json
            .map_or(true, |json| parse(&json, &edge_code, published_version).is_ok());
        let pending_changes = if readable {
            review_draft(c, row.get(0), &edge_code).await?.changes.len()
        } else {
            0
        };
        edges.push(EdgeSummary {
            site_code: row.get(1),
            edge_code,
            name: row.get(3),
            revision: row.get(4),
            last_seen_at: row.get(5),
            online,
            published_version,
            pending_changes,
            apply_state: state,
            reported_hash,
            agent_version: row.get(15),
        });
    }
    Ok(edges)
}

pub async fn read_tree(client: &mut Client, edge_code: &str) -> Result<EdgeTree, ConfigError> {
    let tx = begin_read(client).await?;
    let c = &tx;
    let edge = find_edge(c, edge_code, "").await?;
    let summary = read_summaries(c, Some(edge.id))
        .await?
        .pop()
        .ok_or_else(ConfigError::internal)?;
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
        edge: summary,
        connections,
        orphan_devices: devices.remove(&None).unwrap_or_default(),
    })
}
