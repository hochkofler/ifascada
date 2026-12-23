//! Lectura del catalogo: el arbol que muestra el panel y la revision del borrador.

use super::catalog::find_edge;
use super::payload::{canonical_driver, tag_enabled};
use super::review::{review_draft, ConfigReview};
use super::versions::{published_codes, PublishedCodes};
use super::ConfigError;
use crate::api::default_edge_stale_after_secs;
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use tokio_postgres::{Client, IsolationLevel, Row};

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
