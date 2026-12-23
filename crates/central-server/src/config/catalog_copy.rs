//! Copia del catalogo de un edge: se guarda con cada version para poder restaurar el borrador.

use super::catalog::merge_patch;
use super::diff::{diff_elements, Element};
use super::payload::{canonical_driver, payload_hash, tag_enabled};
use super::{ConfigChange, ConfigError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tokio_postgres::{GenericClient, Transaction};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Catalog {
    edge_name: String,
    connections: Vec<ConnectionCopy>,
    devices: Vec<DeviceCopy>,
    tags: Vec<TagCopy>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct ConnectionCopy {
    id: i64,
    code: String,
    name: String,
    driver_type: String,
    enabled: bool,
    metadata_json: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct DeviceCopy {
    id: i64,
    code: String,
    name: String,
    driver_type: String,
    connection_code: Option<String>,
    enabled: bool,
    metadata_json: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct TagCopy {
    id: i64,
    code: String,
    device_code: String,
    name: String,
    display_name: String,
    canonical: String,
    value_type: String,
    source: String,
    unit: Option<String>,
    metadata_json: Value,
}

pub(super) async fn read_catalog<C: GenericClient>(
    c: &C,
    edge_id: i64,
) -> Result<Catalog, tokio_postgres::Error> {
    let edge_name = c
        .query_one("SELECT name FROM edges WHERE id = $1", &[&edge_id])
        .await?
        .get(0);
    let connections = c
        .query(
            "SELECT id, connection_code, name, driver_type, enabled, metadata_json
             FROM connections WHERE edge_id = $1 ORDER BY id",
            &[&edge_id],
        )
        .await?;
    let devices = c
        .query(
            "SELECT d.id, d.device_code, d.name, d.driver_type, c.connection_code, d.enabled,
                    d.metadata_json
             FROM devices d
             LEFT JOIN connections c ON c.id = d.connection_id AND c.edge_id = d.edge_id
             WHERE d.edge_id = $1 ORDER BY d.id",
            &[&edge_id],
        )
        .await?;
    let tags = c
        .query(
            "SELECT t.id, t.tag_code, d.device_code, t.name, t.display_name, t.tag_code_canonical,
                    t.value_type, t.source, t.unit, t.metadata_json
             FROM tags t JOIN devices d ON d.id = t.device_id
             WHERE d.edge_id = $1 ORDER BY t.id",
            &[&edge_id],
        )
        .await?;
    Ok(Catalog {
        edge_name,
        connections: connections
            .iter()
            .map(|r| ConnectionCopy {
                id: r.get(0),
                code: r.get(1),
                name: r.get(2),
                driver_type: r.get(3),
                enabled: r.get(4),
                metadata_json: r.get(5),
            })
            .collect(),
        devices: devices
            .iter()
            .map(|r| DeviceCopy {
                id: r.get(0),
                code: r.get(1),
                name: r.get(2),
                driver_type: r.get(3),
                connection_code: r.get(4),
                enabled: r.get(5),
                metadata_json: r.get(6),
            })
            .collect(),
        tags: tags
            .iter()
            .map(|r| TagCopy {
                id: r.get(0),
                code: r.get(1),
                device_code: r.get(2),
                name: r.get(3),
                display_name: r.get(4),
                canonical: r.get(5),
                value_type: r.get(6),
                source: r.get(7),
                unit: r.get(8),
                metadata_json: r.get(9),
            })
            .collect(),
    })
}

pub(super) fn catalog_hash(catalog: &Catalog) -> String {
    payload_hash(&json!(catalog).to_string())
}

// ---------------------------------------------------------------------------
// Lo que no viaja al edge

/// Lo que recibe el edge, por id.
#[derive(Default)]
struct Sent {
    connections: HashSet<i64>,
    devices: HashSet<i64>,
    tags: HashSet<i64>,
}

impl Sent {
    fn add(&mut self, catalog: &Catalog) {
        let mut connections = HashSet::new();
        for c in &catalog.connections {
            if c.enabled && canonical_driver(&c.driver_type).is_some() {
                self.connections.insert(c.id);
                connections.insert(c.code.as_str());
            }
        }
        let mut devices = HashSet::new();
        for d in &catalog.devices {
            let connection = d.connection_code.as_deref();
            if d.enabled && connection.is_some_and(|code| connections.contains(code)) {
                self.devices.insert(d.id);
                devices.insert(d.code.as_str());
            }
        }
        for t in &catalog.tags {
            if tag_enabled(&t.metadata_json) && devices.contains(t.device_code.as_str()) {
                self.tags.insert(t.id);
            }
        }
    }
}

/// Los elementos a comparar de un lado. De lo que el edge recibe en alguno de los dos solo van los
/// campos que el payload no tiene (sus altas y bajas ya figuran ahi); del resto, todos.
fn elements<T>(
    side: &[T],
    other: &[T],
    sent: &HashSet<i64>,
    read: impl Fn(&T, bool) -> (i64, Element),
) -> Vec<Element> {
    let known: HashSet<i64> = other.iter().map(|item| read(item, true).0).collect();
    side.iter()
        .filter_map(|item| {
            let (id, _) = read(item, true);
            let is_sent = sent.contains(&id);
            (!is_sent || known.contains(&id)).then(|| read(item, is_sent).1)
        })
        .collect()
}

fn connection_element(c: &ConnectionCopy, sent: bool) -> (i64, Element) {
    let fields = if sent {
        json!({})
    } else {
        json!({"name": c.name, "driver_type": c.driver_type, "enabled": c.enabled,
               "metadata_json": c.metadata_json})
    };
    (c.id, element(&c.code, Value::Null, fields))
}

fn device_element(d: &DeviceCopy, sent: bool) -> (i64, Element) {
    let fields = if sent {
        json!({"name": d.name})
    } else {
        json!({"name": d.name, "connection_code": d.connection_code, "enabled": d.enabled,
               "metadata_json": d.metadata_json})
    };
    (d.id, element(&d.code, json!(d.connection_code), fields))
}

fn tag_element(t: &TagCopy, sent: bool) -> (i64, Element) {
    let mut fields = json!({"canonical": t.canonical, "unit": t.unit});
    if !sent {
        let enabled = tag_enabled(&t.metadata_json);
        let mut metadata = t.metadata_json.clone();
        if let Some(metadata) = metadata.as_object_mut() {
            metadata.remove("enabled");
        }
        merge_patch(
            &mut fields,
            &json!({"name": t.name, "device_code": t.device_code, "value_type": t.value_type,
                    "source": t.source, "enabled": enabled}),
        );
        fields["metadata_json"] = metadata;
    }
    (t.id, element(&t.code, json!(t.device_code), fields))
}

fn element(code: &str, owner: Value, fields: Value) -> Element {
    Element {
        code: code.to_string(),
        owner,
        fields,
    }
}

/// Lo que cambia entre dos copias y `diff_payload` no puede ver.
pub(super) fn catalog_changes(before: &Catalog, after: &Catalog) -> Vec<ConfigChange> {
    let mut sent = Sent::default();
    sent.add(before);
    sent.add(after);
    let mut changes = Vec::new();
    let edge = |c: &Catalog| vec![element("", Value::Null, json!({"name": c.edge_name}))];
    diff_elements("edge", &edge(before), &edge(after), &mut changes);
    diff_elements(
        "connection",
        &elements(&before.connections, &after.connections, &sent.connections, connection_element),
        &elements(&after.connections, &before.connections, &sent.connections, connection_element),
        &mut changes,
    );
    diff_elements(
        "device",
        &elements(&before.devices, &after.devices, &sent.devices, device_element),
        &elements(&after.devices, &before.devices, &sent.devices, device_element),
        &mut changes,
    );
    diff_elements(
        "tag",
        &elements(&before.tags, &after.tags, &sent.tags, tag_element),
        &elements(&after.tags, &before.tags, &sent.tags, tag_element),
        &mut changes,
    );
    changes
}

// ---------------------------------------------------------------------------
// Restaurar

/// Deja el catalogo de `now` como el de `saved`, con el edge bloqueado. No borra: lo creado despues
/// queda desactivado, porque puede tener historial o trabajo sin publicar. Las filas borradas
/// vuelven con su id, que fija el orden del payload.
pub(super) async fn restore(
    tx: &Transaction<'_>,
    edge_id: i64,
    now: &Catalog,
    saved: &Catalog,
) -> Result<(), ConfigError> {
    if now.edge_name != saved.edge_name {
        tx.execute(
            "UPDATE edges SET name = $2, updated_at = NOW() WHERE id = $1",
            &[&edge_id, &saved.edge_name],
        )
        .await?;
    }
    let connections = restore_connections(tx, edge_id, now, saved).await?;
    let devices = restore_devices(tx, edge_id, now, saved, &connections).await?;
    restore_tags(tx, now, saved, &devices).await
}

/// Los ids de las conexiones restauradas, por codigo.
async fn restore_connections<'a>(
    tx: &Transaction<'_>,
    edge_id: i64,
    now: &Catalog,
    saved: &'a Catalog,
) -> Result<HashMap<&'a str, i64>, ConfigError> {
    let mut ids = HashMap::new();
    for want in &saved.connections {
        let have = now.connections.iter().find(|have| have.code == want.code);
        let id = have.map_or(want.id, |have| have.id);
        ids.insert(want.code.as_str(), id);
        if have.is_some_and(|have| *have == ConnectionCopy { id, ..want.clone() }) {
            continue;
        }
        tx.execute(
            "INSERT INTO connections
             (id, edge_id, connection_code, name, driver_type, enabled, metadata_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (id) DO UPDATE
             SET name = EXCLUDED.name, driver_type = EXCLUDED.driver_type,
                 enabled = EXCLUDED.enabled, metadata_json = EXCLUDED.metadata_json,
                 updated_at = NOW()",
            &[
                &id,
                &edge_id,
                &want.code,
                &want.name,
                &want.driver_type,
                &want.enabled,
                &want.metadata_json,
            ],
        )
        .await?;
    }
    // Las de solo lectura no viajan al edge y el panel no podria volver a activarlas.
    let extra: Vec<i64> = now
        .connections
        .iter()
        .filter(|c| !ids.contains_key(c.code.as_str()))
        .filter(|c| c.enabled && canonical_driver(&c.driver_type).is_some())
        .map(|c| c.id)
        .collect();
    tx.execute(
        "UPDATE connections SET enabled = FALSE, updated_at = NOW() WHERE id = ANY($1)",
        &[&extra],
    )
    .await?;
    Ok(ids)
}

/// Los ids de los equipos restaurados, por codigo.
async fn restore_devices<'a>(
    tx: &Transaction<'_>,
    edge_id: i64,
    now: &Catalog,
    saved: &'a Catalog,
    connections: &HashMap<&str, i64>,
) -> Result<HashMap<&'a str, i64>, ConfigError> {
    let mut ids = HashMap::new();
    for want in &saved.devices {
        let have = now.devices.iter().find(|have| have.code == want.code);
        let id = have.map_or(want.id, |have| have.id);
        ids.insert(want.code.as_str(), id);
        if have.is_some_and(|have| *have == DeviceCopy { id, ..want.clone() }) {
            continue;
        }
        let connection_id = want
            .connection_code
            .as_deref()
            .and_then(|code| connections.get(code));
        tx.execute(
            "INSERT INTO devices
             (id, edge_id, device_code, name, driver_type, connection_id, enabled, metadata_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (id) DO UPDATE
             SET name = EXCLUDED.name, driver_type = EXCLUDED.driver_type,
                 connection_id = EXCLUDED.connection_id, enabled = EXCLUDED.enabled,
                 metadata_json = EXCLUDED.metadata_json",
            &[
                &id,
                &edge_id,
                &want.code,
                &want.name,
                &want.driver_type,
                &connection_id,
                &want.enabled,
                &want.metadata_json,
            ],
        )
        .await?;
    }
    // Los de una conexion que se desactivo ya no viajan: al reactivarla vuelven con ella.
    let extra: Vec<i64> = now
        .devices
        .iter()
        .filter(|d| d.enabled && !ids.contains_key(d.code.as_str()))
        .filter(|d| {
            let connection = d.connection_code.as_deref();
            connection.is_some_and(|code| connections.contains_key(code))
        })
        .map(|d| d.id)
        .collect();
    tx.execute("UPDATE devices SET enabled = FALSE WHERE id = ANY($1)", &[&extra])
        .await?;
    Ok(ids)
}

async fn restore_tags(
    tx: &Transaction<'_>,
    now: &Catalog,
    saved: &Catalog,
    devices: &HashMap<&str, i64>,
) -> Result<(), ConfigError> {
    // Un codigo puede repetirse en dos equipos (cargado por SQL): primero manda el id.
    let current = |want: &TagCopy| {
        now.tags.iter().find(|have| have.id == want.id).or_else(|| {
            now.tags
                .iter()
                .find(|have| have.code == want.code && have.device_code == want.device_code)
        })
    };
    let mut kept = HashSet::new();
    let mut pending = Vec::new();
    let mut renamed = Vec::new();
    for want in &saved.tags {
        let have = current(want);
        let id = have.map_or(want.id, |have| have.id);
        kept.insert(id);
        if have.is_some_and(|have| *have == TagCopy { id, ..want.clone() }) {
            continue;
        }
        if have.is_some_and(|have| have.canonical != want.canonical) {
            renamed.push(id);
        }
        pending.push((id, want));
    }
    // El canonico es unico: dos tags que lo intercambiaron chocarian al restaurar el primero.
    tx.execute(
        "UPDATE tags SET tag_code_canonical = 'ZZ_TMP.ZZ.ZZ.T' || id || '.ZZ.ZZ'
         WHERE id = ANY($1)",
        &[&renamed],
    )
    .await?;
    for (id, want) in pending {
        let device_id = devices
            .get(want.device_code.as_str())
            .ok_or_else(ConfigError::internal)?;
        tx.execute(
            "INSERT INTO tags (id, device_id, tag_code, name, display_name, tag_code_canonical,
                               value_type, source, unit, metadata_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (id) DO UPDATE
             SET device_id = EXCLUDED.device_id, name = EXCLUDED.name,
                 display_name = EXCLUDED.display_name,
                 tag_code_canonical = EXCLUDED.tag_code_canonical,
                 value_type = EXCLUDED.value_type, source = EXCLUDED.source, unit = EXCLUDED.unit,
                 metadata_json = EXCLUDED.metadata_json",
            &[
                &id,
                device_id,
                &want.code,
                &want.name,
                &want.display_name,
                &want.canonical,
                &want.value_type,
                &want.source,
                &want.unit,
                &want.metadata_json,
            ],
        )
        .await?;
    }
    let extra: Vec<i64> = now
        .tags
        .iter()
        .filter(|t| !kept.contains(&t.id) && tag_enabled(&t.metadata_json))
        .filter(|t| devices.contains_key(t.device_code.as_str()))
        .map(|t| t.id)
        .collect();
    tx.execute(
        "UPDATE tags SET metadata_json = metadata_json || '{\"enabled\": false}'
         WHERE id = ANY($1)",
        &[&extra],
    )
    .await?;
    Ok(())
}
