//! Arma el payload de configuracion de un edge a partir del catalogo.

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use tokio_postgres::GenericClient;
use tracing::info;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PayloadMode {
    /// Todo el catalogo, como lo recibe un edge sin versiones publicadas.
    Legacy,
    /// El borrador a publicar: omite conexiones, equipos y tags desactivados.
    Draft,
}

pub fn payload_hash(payload: &str) -> String {
    to_hex(Sha256::digest(payload.as_bytes()).as_slice())
}

/// `None` si el edge no tiene ninguna conexion en el catalogo.
pub async fn build_payload<C: GenericClient>(
    c: &C,
    edge_code: &str,
    mode: PayloadMode,
) -> Result<Option<String>, tokio_postgres::Error> {
    let include_disabled = mode == PayloadMode::Legacy;
    let connection_rows = c
        .query(
            "SELECT c.id, c.connection_code, c.name, c.driver_type, c.metadata_json, c.enabled
             FROM connections c
             JOIN edges e ON e.id = c.edge_id
             WHERE e.edge_code = $1
             ORDER BY c.id",
            &[&edge_code],
        )
        .await?;
    if connection_rows.is_empty() {
        return Ok(None);
    }

    let mut connections_out = Vec::with_capacity(connection_rows.len());
    let mut automations_out: Vec<Value> = Vec::new();
    for row in connection_rows {
        let connection_pk: i64 = row.get(0);
        let connection_code: String = row.get(1);
        let connection_name: String = row.get(2);
        let driver_type: String = row.get(3);
        let metadata_json: Value = row.get(4);
        let connection_enabled: bool = row.get(5);
        if !include_disabled && !connection_enabled {
            continue;
        }
        if canonical_driver(&driver_type).is_none() {
            info!(
                "skipping runtime config connection '{}' with unsupported driver_type '{}'",
                connection_code, driver_type
            );
            continue;
        }
        if let Some(entries) = metadata_json.get("automations").and_then(|v| v.as_array()) {
            for entry in entries {
                if !entry.is_object() {
                    continue;
                }
                automations_out.push(entry.clone());
            }
        }

        let tags_rows = c
            .query(
                "SELECT t.tag_code, t.name, d.device_code, t.source, t.value_type, t.metadata_json
                 FROM tags t
                 JOIN devices d ON d.id = t.device_id
                 WHERE d.connection_id = $1 AND (d.enabled OR $2)
                 ORDER BY t.id",
                &[&connection_pk, &include_disabled],
            )
            .await?;

        let mut tags_out = Vec::with_capacity(tags_rows.len());
        let mut serial_tag_map = Map::new();
        for tr in tags_rows {
            let tag_code: String = tr.get(0);
            let tag_code_for_transport = tag_code.clone();
            let tag_name: String = tr.get(1);
            let device_code: String = tr.get(2);
            let source: String = tr.get(3);
            let source_for_transport = source.clone();
            let value_type: String = tr.get(4);
            let tag_meta: Value = tr.get(5);

            let enabled = tag_enabled(&tag_meta);
            if !include_disabled && !enabled {
                continue;
            }
            let (update_mode, interval_ms) = parse_tag_update_runtime_fields(&tag_meta);

            tags_out.push(json!({
                "id": tag_code,
                "name": tag_name,
                "device_id": device_code,
                "source": source,
                "enabled": enabled,
                "value_type": value_type.to_ascii_lowercase(),
                "update_mode": update_mode,
                "interval_ms": interval_ms,
                "metadata_json": tag_meta.clone()
            }));
            serial_tag_map.insert(
                tag_code_for_transport.clone(),
                Value::String(source_for_transport),
            );

            // Tag-scoped automations: infer trigger.tag_id from the tag context when omitted.
            if let Some(entries) = tag_meta.get("automations").and_then(|v| v.as_array()) {
                for entry in entries {
                    if let Some(enriched) = enrich_automation_with_tag_context(entry, &tag_code_for_transport) {
                        automations_out.push(enriched);
                    }
                }
            }
        }

        let mut transport = build_transport_for_runtime(
            c,
            connection_pk,
            &driver_type,
            &metadata_json,
            include_disabled,
        )
        .await?;
        if driver_type.eq_ignore_ascii_case("SerialAscii") {
            if !transport.is_object() {
                transport = Value::Object(Map::new());
            }
            if let Some(obj) = transport.as_object_mut() {
                if !obj.contains_key("tag_map") {
                    obj.insert("tag_map".to_string(), Value::Object(serial_tag_map));
                }
            }
        }
        let timeout_ms = extract_connection_timeout_ms(&metadata_json).unwrap_or(1500);
        let reconnect_delay_ms = extract_reconnect_delay_ms(&metadata_json).unwrap_or(1000);
        let max_retries = extract_max_retries(&metadata_json);

        connections_out.push(json!({
            "id": connection_code,
            "name": connection_name,
            "driver_type": driver_type,
            "timeout_ms": timeout_ms,
            "reconnect_delay_ms": reconnect_delay_ms,
            "max_retries": max_retries,
            "transport": transport,
            "tags": tags_out
        }));
    }

    let payload = json!({
        "connections": connections_out,
        "automations": automations_out
    });
    Ok(Some(payload.to_string()))
}

/// El nombre con que el agente registra el driver, o `None` si no lo soporta.
pub(super) fn canonical_driver(driver_type: &str) -> Option<&'static str> {
    ["ModbusRTU", "ModbusTCP", "S7", "SerialAscii", "Simulator"]
        .into_iter()
        .find(|name| name.eq_ignore_ascii_case(driver_type.trim()))
}

/// Los tags guardan `enabled` en sus metadatos; sin la clave estan activos.
pub(super) fn tag_enabled(metadata_json: &Value) -> bool {
    metadata_json
        .get("enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

fn enrich_automation_with_tag_context(entry: &Value, tag_code: &str) -> Option<Value> {
    let mut auto = entry.as_object()?.clone();
    let mut trigger = auto
        .get("trigger")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    if !trigger.contains_key("tag_id") {
        trigger.insert("tag_id".to_string(), Value::String(tag_code.to_string()));
    }
    auto.insert("trigger".to_string(), Value::Object(trigger));
    Some(Value::Object(auto))
}

async fn build_transport_for_runtime<C: GenericClient>(
    c: &C,
    connection_pk: i64,
    driver_type: &str,
    metadata_json: &Value,
    include_disabled: bool,
) -> Result<Value, tokio_postgres::Error> {
    if driver_type.eq_ignore_ascii_case("ModbusRTU") {
        let mut out = Map::new();
        let serial = metadata_json
            .pointer("/transport/serial")
            .cloned()
            .or_else(|| metadata_json.get("serial").cloned())
            .unwrap_or_else(|| json!({"port":"COM10","baud_rate":9600,"data_bits":8,"stop_bits":1,"parity":"N"}));
        out.insert("serial".to_string(), serial);

        if let Some(protocol) = metadata_json.get("protocol").and_then(|v| v.as_object()) {
            for (k, v) in protocol {
                out.insert(k.clone(), v.clone());
            }
        }

        let device_rows = c
            .query(
                "SELECT device_code, metadata_json
                 FROM devices
                 WHERE connection_id = $1 AND (enabled OR $2)",
                &[&connection_pk, &include_disabled],
            )
            .await?;
        let mut device_unit_map = Map::new();
        for dr in device_rows {
            let device_code: String = dr.get(0);
            let meta: Value = dr.get(1);
            if let Some(unit) = meta
                .pointer("/modbus/slave_id")
                .and_then(|v| v.as_u64())
                .and_then(|v| u8::try_from(v).ok())
            {
                device_unit_map.insert(
                    device_code,
                    Value::Number(serde_json::Number::from(unit)),
                );
            }
        }
        out.insert("device_unit_map".to_string(), Value::Object(device_unit_map));
        return Ok(Value::Object(out));
    }

    if driver_type.eq_ignore_ascii_case("SerialAscii") {
        let mut out = Map::new();
        if let Some(serial) = metadata_json.pointer("/transport/serial").cloned() {
            out.insert("serial".to_string(), serial);
        }
        // Los edges sin versiones nunca lo recibieron y sus bytes no deben cambiar.
        if !include_disabled {
            if let Some(mock) = metadata_json.pointer("/transport/mock").cloned() {
                out.insert("mock".to_string(), mock);
            }
        }
        if let Some(frame) = metadata_json.get("frame").cloned() {
            out.insert("frame".to_string(), frame);
        }
        if let Some(parser) = metadata_json.get("parser").cloned() {
            out.insert("parser".to_string(), parser);
        }
        if let Some(read_timeout_ms) = metadata_json
            .pointer("/frame/read_timeout_ms")
            .and_then(|v| v.as_u64())
            .or_else(|| metadata_json.get("read_timeout_ms").and_then(|v| v.as_u64()))
        {
            out.insert(
                "read_timeout_ms".to_string(),
                Value::Number(serde_json::Number::from(read_timeout_ms)),
            );
        }
        return Ok(Value::Object(out));
    }

    if let Some(transport) = metadata_json.get("transport").cloned() {
        return Ok(transport);
    }
    Ok(metadata_json.clone())
}

fn extract_connection_timeout_ms(metadata_json: &Value) -> Option<u64> {
    metadata_json
        .pointer("/timeouts/request_timeout_ms")
        .and_then(|v| v.as_u64())
        .or_else(|| metadata_json.get("timeout_ms").and_then(|v| v.as_u64()))
}

fn extract_reconnect_delay_ms(metadata_json: &Value) -> Option<u64> {
    metadata_json
        .pointer("/timeouts/reconnect_delay_ms")
        .and_then(|v| v.as_u64())
        .or_else(|| metadata_json.get("reconnect_delay_ms").and_then(|v| v.as_u64()))
}

fn extract_max_retries(metadata_json: &Value) -> Option<u32> {
    metadata_json
        .pointer("/timeouts/max_retries")
        .and_then(|v| v.as_u64())
        .and_then(|v| u32::try_from(v).ok())
        .or_else(|| {
            metadata_json
                .get("max_retries")
                .and_then(|v| v.as_u64())
                .and_then(|v| u32::try_from(v).ok())
        })
}

fn parse_tag_update_runtime_fields(tag_meta: &Value) -> (String, u64) {
    let update_mode = tag_meta
        .get("update_mode")
        .and_then(|v| v.as_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "polling".to_string());
    let interval_ms = tag_meta
        .get("interval_ms")
        .and_then(|v| v.as_u64())
        .unwrap_or(1000);
    (update_mode, interval_ms)
}

pub(crate) fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}
