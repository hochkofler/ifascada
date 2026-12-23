//! Diferencias entre dos payloads, por elemento del catalogo.
//!
//! El payload repite algunos datos (la direccion de un tag tambien viaja en el `tag_map`, y su
//! intervalo en los metadatos). Cada cambio se informa una sola vez, en el elemento que la persona
//! edita y con el nombre de campo de la API del catalogo.

use serde::Serialize;
use serde_json::{json, Map, Value};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FieldChange {
    pub path: String,
    /// `null` si el campo no existia; un `null` escrito en la configuracion va como texto "null".
    /// El agente los distingue: sin el campo usa su valor por defecto, con `null` lo rechaza.
    pub before: Value,
    /// Igual que `before`: `null` si el campo deja de existir.
    pub after: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ConfigChange {
    pub entity: &'static str,
    pub code: String,
    /// `added`, `changed` o `removed`.
    pub kind: &'static str,
    pub fields: Vec<FieldChange>,
}

pub fn diff_payload(published: &Value, draft: &Value) -> Vec<ConfigChange> {
    let (before, after) = (Elements::read(published), Elements::read(draft));
    let mut changes = Vec::new();
    diff_elements(
        "connection",
        &before.connections,
        &after.connections,
        &mut changes,
    );
    diff_elements("device", &before.devices, &after.devices, &mut changes);
    diff_elements("tag", &before.tags, &after.tags, &mut changes);
    diff_elements(
        "automation",
        &before.automations,
        &after.automations,
        &mut changes,
    );
    changes
}

pub(super) struct Element {
    pub(super) code: String,
    /// A quien pertenece: distingue los codigos repetidos (tags en dos equipos, automatizaciones
    /// copiadas de un tag a otro).
    pub(super) owner: Value,
    pub(super) fields: Value,
}

#[derive(Default)]
struct Elements {
    connections: Vec<Element>,
    devices: Vec<Element>,
    tags: Vec<Element>,
    automations: Vec<Element>,
}

impl Elements {
    fn read(payload: &Value) -> Self {
        let mut out = Self::default();
        for connection in list(&payload["connections"]) {
            out.add_connection(connection);
        }
        for automation in list(&payload["automations"]) {
            let mut fields = object(automation);
            // Un `id` que no es texto queda como campo: el agente descarta esa automatizacion.
            let code = automation["id"].as_str();
            if code.is_some() {
                fields.remove("id");
            }
            out.automations.push(Element {
                code: code.unwrap_or_default().to_string(),
                owner: automation["trigger"]["tag_id"].clone(),
                fields: Value::Object(fields),
            });
        }
        out
    }

    fn add_connection(&mut self, connection: &Value) {
        let mut fields = object(connection);
        let code = fields.remove("id").unwrap_or_default();
        fields.remove("tags");
        let mut units = Map::new();
        if let Some(Value::Object(transport)) = fields.get_mut("transport") {
            units = object(&transport.remove("device_unit_map").unwrap_or_default());
            // Con otro driver, un `tag_map` lo escribio alguien y cambia lo que hace el agente.
            // Misma comparacion que `payload.rs`.
            let driver = connection["driver_type"].as_str().unwrap_or_default();
            if driver.eq_ignore_ascii_case("SerialAscii") {
                drop_derived_transport(transport, list(&connection["tags"]));
            }
        }
        self.connections.push(Element {
            code: code.as_str().unwrap_or_default().to_string(),
            owner: Value::Null,
            fields: Value::Object(fields),
        });

        // El payload no lista los equipos: figuran por su numero de esclavo o por sus tags.
        let tags = list(&connection["tags"]);
        let first_device = self.devices.len();
        for device in units
            .keys()
            .map(String::as_str)
            .chain(tags.iter().filter_map(|t| t["device_id"].as_str()))
        {
            if self.devices[first_device..]
                .iter()
                .any(|known| known.code == device)
            {
                continue;
            }
            let mut fields = json!({"connection_code": code});
            if let Some(unit) = units.get(device) {
                fields["modbus"] = json!({"slave_id": unit});
            }
            self.devices.push(Element {
                code: device.to_string(),
                owner: code.clone(),
                fields,
            });
        }
        self.tags.extend(tags.iter().map(tag_element));
    }
}

fn tag_element(tag: &Value) -> Element {
    let mut fields = object(tag);
    let code = fields.remove("id").unwrap_or_default();
    let device = fields.remove("device_id").unwrap_or_default();
    fields.insert("device_code".to_string(), device.clone());
    if let Some(Value::Object(metadata)) = fields.get_mut("metadata_json") {
        for key in ["enabled", "update_mode", "interval_ms"] {
            if metadata.get(key).is_some_and(|value| *value == tag[key]) {
                metadata.remove(key);
            }
        }
        // `payload.rs` las copia a la lista general, salvo las que no son objetos.
        if metadata
            .get("automations")
            .is_some_and(|v| v.is_array() && list(v).iter().all(Value::is_object))
        {
            metadata.remove("automations");
        }
    }
    Element {
        code: code.as_str().unwrap_or_default().to_string(),
        owner: device,
        fields: Value::Object(fields),
    }
}

/// Quita lo que `payload.rs` copia de los tags y de `frame` en las conexiones SerialAscii.
fn drop_derived_transport(transport: &mut Map<String, Value>, tags: &[Value]) {
    let sources: Map<String, Value> = tags
        .iter()
        .filter_map(|tag| Some((tag["id"].as_str()?.to_string(), tag["source"].clone())))
        .collect();
    if transport.get("tag_map") == Some(&Value::Object(sources)) {
        transport.remove("tag_map");
    }
    let frame_timeout = transport
        .get("frame")
        .and_then(|frame| frame.get("read_timeout_ms"));
    if frame_timeout.is_some() && frame_timeout == transport.get("read_timeout_ms") {
        transport.remove("read_timeout_ms");
    }
}

pub(super) fn diff_elements(
    entity: &'static str,
    before: &[Element],
    after: &[Element],
    changes: &mut Vec<ConfigChange>,
) {
    // Primero los que siguen en el mismo lugar; con el resto, basta el codigo.
    let mut pairs: Vec<Option<usize>> = vec![None; before.len()];
    let mut paired = vec![false; after.len()];
    for same_owner in [true, false] {
        for (old, pair) in before
            .iter()
            .zip(&mut pairs)
            .filter(|(_, pair)| pair.is_none())
        {
            *pair = after.iter().enumerate().position(|(i, new)| {
                !paired[i] && old.code == new.code && (!same_owner || old.owner == new.owner)
            });
            if let Some(i) = *pair {
                paired[i] = true;
            }
        }
    }

    let mut push = |code: &str, kind, before: Option<&Value>, after: Option<&Value>| {
        let mut fields = Vec::new();
        diff_fields("", before, after, &mut fields);
        if kind != "changed" || !fields.is_empty() {
            changes.push(ConfigChange {
                entity,
                code: code.to_string(),
                kind,
                fields,
            });
        }
    };
    for (old, pair) in before.iter().zip(&pairs) {
        match pair {
            Some(i) => push(
                &old.code,
                "changed",
                Some(&old.fields),
                Some(&after[*i].fields),
            ),
            None => push(&old.code, "removed", Some(&old.fields), None),
        }
    }
    for (new, _) in after.iter().zip(&paired).filter(|(_, paired)| !**paired) {
        push(&new.code, "added", None, Some(&new.fields));
    }
}

/// Baja hasta el campo exacto. `None` es un campo ausente, que no es lo mismo que `null`.
fn diff_fields(
    path: &str,
    before: Option<&Value>,
    after: Option<&Value>,
    out: &mut Vec<FieldChange>,
) {
    if before == after {
        return;
    }
    let empty = Map::new();
    let (old, new) = match (before, after) {
        (Some(Value::Object(old)), Some(Value::Object(new))) => (old, new),
        (Some(Value::Object(old)), None) if !old.is_empty() => (old, &empty),
        (None, Some(Value::Object(new))) if !new.is_empty() => (&empty, new),
        _ => {
            out.push(FieldChange {
                path: path.to_string(),
                before: shown(before),
                after: shown(after),
            });
            return;
        }
    };
    for key in old
        .keys()
        .chain(new.keys().filter(|key| !old.contains_key(*key)))
    {
        let path = if path.is_empty() {
            key.clone()
        } else {
            format!("{path}.{key}")
        };
        diff_fields(&path, old.get(key), new.get(key), out);
    }
}

/// Ver `FieldChange::before`.
fn shown(value: Option<&Value>) -> Value {
    match value {
        None => Value::Null,
        Some(Value::Null) => json!("null"),
        Some(value) => value.clone(),
    }
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tag(id: &str, device: &str, source: &str) -> Value {
        json!({"id": id, "name": id, "device_id": device, "source": source, "enabled": true,
               "value_type": "float", "update_mode": "polling", "interval_ms": 1000,
               "metadata_json": {"update_mode": "polling", "interval_ms": 1000}})
    }

    fn bus() -> Value {
        json!({"id": "BUS", "name": "Bus", "driver_type": "ModbusRTU", "timeout_ms": 1500,
               "reconnect_delay_ms": 1000, "max_retries": null,
               "transport": {"serial": {"port": "COM10", "baud_rate": 9600},
                             "device_unit_map": {"D1": 1, "D2": 2}},
               "tags": [tag("T1", "D1", "hr:0:u16"), tag("T2", "D2", "hr:0:u16")]})
    }

    fn scale() -> Value {
        json!({"id": "BALA", "name": "Balanza", "driver_type": "SerialAscii", "timeout_ms": 200,
               "reconnect_delay_ms": 1000, "max_retries": null,
               "transport": {"serial": {"port": "COM3"}, "frame": {"read_timeout_ms": 30},
                             "read_timeout_ms": 30, "tag_map": {"PESO": "scale:compound"}},
               "tags": [tag("PESO", "B1", "scale:compound")]})
    }

    fn automation(id: &str, tag: &str, threshold: i64) -> Value {
        json!({"id": id, "trigger": {"tag_id": tag, "threshold": threshold}, "actions": []})
    }

    fn base() -> Value {
        json!({"connections": [bus(), scale()], "automations": [automation("A1", "PESO", 0)]})
    }

    fn field(path: &str, before: Value, after: Value) -> FieldChange {
        FieldChange {
            path: path.to_string(),
            before,
            after,
        }
    }

    /// Aplica `edit` a una copia de `base` y compara el resultado contra ella.
    fn diff_after(edit: impl FnOnce(&mut Value)) -> Vec<ConfigChange> {
        let mut draft = base();
        edit(&mut draft);
        diff_payload(&base(), &draft)
    }

    fn summary(changes: &[ConfigChange]) -> Vec<(&str, &str, &str)> {
        changes
            .iter()
            .map(|c| (c.entity, c.code.as_str(), c.kind))
            .collect()
    }

    #[track_caller]
    fn assert_changed(changes: &[ConfigChange], entity: &str, code: &str, fields: &[FieldChange]) {
        assert_eq!(
            summary(changes),
            [(entity, code, "changed")],
            "{changes:#?}"
        );
        assert_eq!(changes[0].fields, fields);
    }

    #[test]
    fn iguales() {
        assert_eq!(diff_after(|_| {}), []);
    }

    #[test]
    fn el_orden_de_las_claves_no_cuenta() {
        let a = r#"{"connections":[{"id":"C","name":"C","transport":{"host":"h","port":1},"tags":[]}],"automations":[]}"#;
        let b = r#"{"automations":[],"connections":[{"tags":[],"transport":{"port":1,"host":"h"},"name":"C","id":"C"}]}"#;
        let parse = |raw| serde_json::from_str::<Value>(raw).expect("json");
        assert_eq!(diff_payload(&parse(a), &parse(b)), []);
    }

    #[test]
    fn cambio_de_un_campo_de_conexion() {
        let changes =
            diff_after(|d| d["connections"][0]["transport"]["serial"]["port"] = json!("COM4"));
        let expected = field("transport.serial.port", json!("COM10"), json!("COM4"));
        assert_changed(&changes, "connection", "BUS", &[expected]);
    }

    #[test]
    fn cambio_de_un_campo_de_tag() {
        let changes = diff_after(|d| d["connections"][0]["tags"][0]["name"] = json!("Presion"));
        assert_changed(
            &changes,
            "tag",
            "T1",
            &[field("name", json!("T1"), json!("Presion"))],
        );
    }

    #[test]
    fn lo_que_el_payload_repite_se_informa_una_vez() {
        // La direccion tambien viaja en el `tag_map` de SerialAscii.
        let changes = diff_after(|d| {
            d["connections"][1]["tags"][0]["source"] = json!("scale:value");
            d["connections"][1]["transport"]["tag_map"]["PESO"] = json!("scale:value");
        });
        let expected = field("source", json!("scale:compound"), json!("scale:value"));
        assert_changed(&changes, "tag", "PESO", &[expected]);

        // El intervalo tambien viaja en los metadatos del tag.
        let changes = diff_after(|d| {
            d["connections"][0]["tags"][0]["interval_ms"] = json!(500);
            d["connections"][0]["tags"][0]["metadata_json"]["interval_ms"] = json!(500);
        });
        assert_changed(
            &changes,
            "tag",
            "T1",
            &[field("interval_ms", json!(1000), json!(500))],
        );

        let changes = diff_after(|d| {
            d["connections"][1]["transport"]["frame"]["read_timeout_ms"] = json!(50);
            d["connections"][1]["transport"]["read_timeout_ms"] = json!(50);
        });
        let expected = field("transport.frame.read_timeout_ms", json!(30), json!(50));
        assert_changed(&changes, "connection", "BALA", &[expected]);
    }

    #[test]
    fn metadatos_anidados() {
        let changes = diff_after(|d| {
            d["connections"][0]["tags"][0]["metadata_json"]["pipeline"] =
                json!({"scale": {"factor": 0.1}});
        });
        let expected = field(
            "metadata_json.pipeline.scale.factor",
            Value::Null,
            json!(0.1),
        );
        assert_changed(&changes, "tag", "T1", &[expected]);
    }

    #[test]
    fn esclavo_de_un_equipo() {
        let changes =
            diff_after(|d| d["connections"][0]["transport"]["device_unit_map"]["D1"] = json!(9));
        assert_changed(
            &changes,
            "device",
            "D1",
            &[field("modbus.slave_id", json!(1), json!(9))],
        );
    }

    #[test]
    fn altas() {
        let changes = diff_after(|d| {
            let tags = d["connections"][0]["tags"].as_array_mut().expect("tags");
            tags.push(tag("T3", "D3", "hr:7:u16"));
            d["connections"][0]["transport"]["device_unit_map"]["D3"] = json!(3);
        });
        assert_eq!(
            summary(&changes),
            [("device", "D3", "added"), ("tag", "T3", "added")]
        );
        assert_eq!(
            changes[0].fields,
            [
                field("connection_code", Value::Null, json!("BUS")),
                field("modbus.slave_id", Value::Null, json!(3)),
            ]
        );
        assert!(changes[1]
            .fields
            .contains(&field("source", Value::Null, json!("hr:7:u16"))));
        // La marca de codigo no es un campo.
        assert!(changes[1].fields.iter().all(|f| f.path != "id"));
    }

    #[test]
    fn bajas() {
        let changes = diff_after(|d| {
            d["connections"]
                .as_array_mut()
                .expect("connections")
                .remove(1);
            d["automations"] = json!([]);
        });
        assert_eq!(
            summary(&changes),
            [
                ("connection", "BALA", "removed"),
                ("device", "B1", "removed"),
                ("tag", "PESO", "removed"),
                ("automation", "A1", "removed"),
            ]
        );
        let port = field("transport.serial.port", json!("COM3"), Value::Null);
        assert!(changes[0].fields.contains(&port));
    }

    #[test]
    fn un_tag_que_cambia_de_equipo_es_un_cambio() {
        // Mismo bus.
        let changes = diff_after(|d| d["connections"][0]["tags"][0]["device_id"] = json!("D2"));
        assert_changed(
            &changes,
            "tag",
            "T1",
            &[field("device_code", json!("D1"), json!("D2"))],
        );

        // Otra conexion; D2 sigue en el bus por su numero de esclavo.
        let changes = diff_after(|d| {
            let mut moved = d["connections"][0]["tags"]
                .as_array_mut()
                .expect("tags")
                .remove(1);
            moved["device_id"] = json!("B1");
            d["connections"][1]["transport"]["tag_map"]["T2"] = moved["source"].clone();
            d["connections"][1]["tags"]
                .as_array_mut()
                .expect("tags")
                .push(moved);
        });
        assert_changed(
            &changes,
            "tag",
            "T2",
            &[field("device_code", json!("D2"), json!("B1"))],
        );
    }

    #[test]
    fn un_equipo_que_cambia_de_conexion_es_un_cambio() {
        let mut published = base();
        published["connections"][0]["transport"]["device_unit_map"] = json!({});
        let mut draft = published.clone();
        let moved = draft["connections"][0]["tags"]
            .as_array_mut()
            .expect("tags")
            .remove(1);
        draft["connections"][1]["transport"]["tag_map"]["T2"] = moved["source"].clone();
        draft["connections"][1]["tags"]
            .as_array_mut()
            .expect("tags")
            .push(moved);
        let expected = field("connection_code", json!("BUS"), json!("BALA"));
        assert_changed(
            &diff_payload(&published, &draft),
            "device",
            "D2",
            &[expected],
        );
    }

    #[test]
    fn automatizaciones() {
        let changes = diff_after(|d| d["automations"][0]["trigger"]["threshold"] = json!(5));
        let expected = field("trigger.threshold", json!(0), json!(5));
        assert_changed(&changes, "automation", "A1", &[expected]);

        // Las de un tag viajan tambien en sus metadatos.
        let changes = diff_after(|d| {
            d["automations"]
                .as_array_mut()
                .expect("list")
                .push(automation("A2", "T1", 1));
            d["connections"][0]["tags"][0]["metadata_json"]["automations"] =
                json!([{"id": "A2", "trigger": {"threshold": 1}, "actions": []}]);
        });
        assert_eq!(summary(&changes), [("automation", "A2", "added")]);
    }

    #[test]
    fn automatizaciones_con_el_mismo_codigo_en_dos_tags() {
        let published = json!({"connections": [],
            "automations": [automation("A", "T1", 0), automation("A", "T2", 0)]});
        let mut draft = json!({"connections": [], "automations": [automation("A", "T2", 0)]});
        let changes = diff_payload(&published, &draft);
        assert_eq!(summary(&changes), [("automation", "A", "removed")]);
        let trigger = field("trigger.tag_id", json!("T1"), Value::Null);
        assert!(changes[0].fields.contains(&trigger));

        draft["automations"] = json!([automation("A", "T1", 0), automation("A", "T2", 7)]);
        let expected = field("trigger.threshold", json!(0), json!(7));
        assert_changed(
            &diff_payload(&published, &draft),
            "automation",
            "A",
            &[expected],
        );
    }

    /// El agente distingue una clave ausente (usa su valor por defecto) de un `null` (la rechaza).
    #[test]
    fn un_null_explicito_es_un_cambio() {
        let absent_to_null = |path| field(path, Value::Null, json!("null"));

        let changes =
            diff_after(|d| d["connections"][0]["transport"]["serial"]["parity"] = Value::Null);
        assert_changed(
            &changes,
            "connection",
            "BUS",
            &[absent_to_null("transport.serial.parity")],
        );

        let changes = diff_after(|d| d["automations"][0]["enabled"] = Value::Null);
        assert_changed(&changes, "automation", "A1", &[absent_to_null("enabled")]);

        // Tambien al quitarlo.
        let mut published = base();
        published["automations"][0]["enabled"] = Value::Null;
        let expected = field("enabled", json!("null"), Value::Null);
        assert_changed(
            &diff_payload(&published, &base()),
            "automation",
            "A1",
            &[expected],
        );

        // Con un valor anterior tampoco se confunde con quitar el campo.
        let changes =
            diff_after(|d| d["connections"][0]["transport"]["serial"]["port"] = Value::Null);
        let expected = field("transport.serial.port", json!("COM10"), json!("null"));
        assert_changed(&changes, "connection", "BUS", &[expected]);
    }

    #[test]
    fn una_automatizacion_que_pierde_su_id_es_un_cambio() {
        let mut published = base();
        published["automations"][0]["id"] = json!("");
        let mut draft = published.clone();
        draft["automations"][0]["id"] = Value::Null;
        let expected = field("id", Value::Null, json!("null"));
        assert_changed(
            &diff_payload(&published, &draft),
            "automation",
            "",
            &[expected],
        );
    }

    #[test]
    fn un_null_dentro_de_un_objeto_nuevo_es_un_cambio() {
        let changes =
            diff_after(|d| d["connections"][0]["transport"]["extra"] = json!({"a": null}));
        let expected = field("transport.extra.a", Value::Null, json!("null"));
        assert_changed(&changes, "connection", "BUS", &[expected]);
    }

    /// En ModbusRTU un `tag_map` explicito hace que el agente ignore los esclavos de los equipos,
    /// aunque repita las direcciones de los tags.
    #[test]
    fn un_tag_map_explicito_es_un_cambio_fuera_de_serial_ascii() {
        let map = json!({"T1": "hr:0:u16", "T2": "hr:0:u16"});
        let changes = diff_after(|d| d["connections"][0]["transport"]["tag_map"] = map.clone());
        let expected = [
            field("transport.tag_map.T1", Value::Null, json!("hr:0:u16")),
            field("transport.tag_map.T2", Value::Null, json!("hr:0:u16")),
        ];
        assert_changed(&changes, "connection", "BUS", &expected);
    }
}
