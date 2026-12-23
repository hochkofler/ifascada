//! Avisos que impiden publicar un borrador: lo que el agente rechazaria o no podria usar.
//!
//! Las gramaticas son las de `driver-config`, las mismas con que el agente arma sus drivers. Un
//! aviso de mas impediria publicar un edge que hoy funciona, asi que se revisa lo que el agente
//! realmente lee: por ejemplo, un `tag_map` explicito manda sobre las direcciones de los tags.

use super::payload::canonical_driver;
use domain::tag::TagUpdateMode;
use driver_config::modbus::ModbusPoint;
use driver_config::s7;
use driver_config::serial::{
    compile_frame, compile_parser, parse_output_mode, CompiledParser, FrameConfig, ParserConfig,
    SerialOutputMode,
};
use driver_config::tag::{parse_update_mode, parse_value_type};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::BTreeSet;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ConfigIssue {
    pub entity: &'static str,
    pub code: String,
    pub field: String,
    pub message: String,
}

pub fn validate_payload(draft: &Value) -> Vec<ConfigIssue> {
    let mut issues = Vec::new();
    for connection in list(&draft["connections"]) {
        check_connection(connection, &mut issues);
    }
    check_shared_ports(list(&draft["connections"]), &mut issues);
    issues
}

fn check_connection(connection: &Value, issues: &mut Vec<ConfigIssue>) {
    let transport = &connection["transport"];
    let name = label(connection);
    let mut report = |field: &str, message: String| {
        issues.push(issue("connection", text(&connection["id"]), field, message));
    };

    let written = text(&connection["driver_type"]).trim();
    let driver = canonical_driver(written).unwrap_or_default();
    // El registro del agente distingue mayusculas, y un driver desconocido le impide arrancar.
    if !driver.is_empty() && driver != written {
        report(
            "driver_type",
            format!("El driver de la conexión {name} figura como «{written}», pero el agente solo reconoce «{driver}»."),
        );
    }

    if matches!(driver, "S7" | "ModbusTCP") && text(&transport["host"]).trim().is_empty() {
        report(
            "transport.host",
            format!("Falta la dirección IP o el nombre de red del equipo en la conexión {name}."),
        );
    }
    if uses_serial_port(driver, transport) && serial_port(transport).is_empty() {
        report(
            "transport.serial.port",
            format!("Falta el puerto serie en la conexión {name} (por ejemplo, COM3)."),
        );
    }

    // Queda en `None` si el parser no compila: no se puede saber que campos tiene.
    let mut parser = None;
    if driver == "SerialAscii" {
        if read::<FrameConfig>(transport, "frame")
            .and_then(|c| compile_frame(&c).ok())
            .is_none()
        {
            report(
                "frame",
                format!("La trama (frame) de la conexión {name} no es válida: revise el modo, el terminador y las expresiones regulares de inicio y fin."),
            );
        }
        parser = read::<ParserConfig>(transport, "parser").and_then(|c| compile_parser(&c).ok());
        if parser.is_none() {
            report(
                "parser",
                format!("El parser de la conexión {name} no es válido: revise la versión, las expresiones regulares y los grupos de cada campo."),
            );
        }
    }

    let tags = list(&connection["tags"]);
    let sources = tag_sources(transport, tags);
    let explicit_map = transport["tag_map"].is_object() && driver != "SerialAscii";
    for source in &sources {
        let Err(reason) = check_source(driver, source.address, parser.as_ref()) else {
            continue;
        };
        issues.push(match source.tag {
            Some(tag) if !explicit_map => issue(
                "tag",
                source.code,
                "source",
                format!("La dirección «{}» del tag {} no es válida: {reason}.", source.address, label(tag)),
            ),
            // La direccion esta en la conexion: cambiar la del tag no la corregiria.
            tag => issue(
                "connection",
                text(&connection["id"]),
                "transport.tag_map",
                format!(
                    "El tag_map de la conexión {name} tiene una dirección no válida para el tag {}: «{}»; {reason}.",
                    tag.map_or(format!("«{}»", source.code), label),
                    source.address
                ),
            ),
        });
    }
    if driver == "ModbusRTU" {
        check_slaves(transport, &sources, &name, issues);
    }
    for tag in tags {
        check_tag(tag, issues);
    }
}

fn check_tag(tag: &Value, issues: &mut Vec<ConfigIssue>) {
    let name = label(tag);
    let mut report = |field: &str, message: String| {
        issues.push(issue("tag", text(&tag["id"]), field, message));
    };
    if let Some(value_type) = tag["value_type"].as_str() {
        if parse_value_type(value_type).is_err() {
            report(
                "value_type",
                format!("El tipo de valor «{value_type}» del tag {name} no existe. Use float, integer, boolean o string."),
            );
        }
    }
    match parse_update_mode(tag["update_mode"].as_str(), tag["interval_ms"].as_u64()) {
        Err(_) => report(
            "update_mode",
            format!("El modo de actualización «{}» del tag {name} no existe. Use polling, on_change, on_message o polling_on_change.", text(&tag["update_mode"])),
        ),
        Ok(TagUpdateMode::Polling { interval_ms: 0 } | TagUpdateMode::PollingOnChange { interval_ms: 0 }) => report(
            "interval_ms",
            format!("El intervalo del tag {name} debe ser mayor que 0 milisegundos."),
        ),
        Ok(_) => {}
    }
}

/// Una direccion que el driver va a leer, y de donde sale.
struct TagSource<'a> {
    code: &'a str,
    address: &'a str,
    /// `None` si el `tag_map` nombra un tag que no esta en la conexion: el agente la lee igual.
    tag: Option<&'a Value>,
    /// El esclavo que indica el propio `tag_map` (ModbusRTU).
    unit: &'a Value,
}

/// Sin `tag_map` explicito el agente lo arma con las direcciones de los tags.
fn tag_sources<'a>(transport: &'a Value, tags: &'a [Value]) -> Vec<TagSource<'a>> {
    let Some(map) = transport["tag_map"].as_object() else {
        return tags
            .iter()
            .map(|tag| TagSource {
                code: text(&tag["id"]),
                address: text(&tag["source"]),
                tag: Some(tag),
                unit: &transport["device_unit_map"][text(&tag["device_id"])],
            })
            .collect();
    };
    map.iter()
        .map(|(code, entry)| TagSource {
            code,
            address: entry.as_str().unwrap_or(text(&entry["source"])),
            tag: tags.iter().find(|tag| tag["id"] == code.as_str()),
            unit: &entry["unit_id"],
        })
        .collect()
}

fn check_source(driver: &str, source: &str, parser: Option<&CompiledParser>) -> Result<(), String> {
    match driver {
        "S7" if s7::parse_tag(source).is_err() => {
            Err("use área:posición:tipo, por ejemplo v:8036:f32 o db1:10.0:bool".to_string())
        }
        "ModbusRTU" | "ModbusTCP" if ModbusPoint::parse(source).is_err() => Err(
            "use área:registro:tipo y, si hace falta, la escala; por ejemplo hr:100:i16:0.1"
                .to_string(),
        ),
        "SerialAscii" => check_serial_source(source, parser),
        _ => Ok(()),
    }
}

fn check_serial_source(source: &str, parser: Option<&CompiledParser>) -> Result<(), String> {
    let output = parse_output_mode(source).map_err(|_| {
        "use scale:compound, scale:value, scale:unit, raw o field:campo".to_string()
    })?;
    match (output, parser) {
        (SerialOutputMode::Field(field), Some(CompiledParser::Legacy(_))) => Err(format!(
            "el parser de la conexión no define el campo «{field}»"
        )),
        (SerialOutputMode::Field(field), Some(CompiledParser::Fields(fields)))
            if !fields.contains_key(&field) =>
        {
            Err(format!(
                "el parser de la conexión no define el campo «{field}»"
            ))
        }
        (SerialOutputMode::Field(_) | SerialOutputMode::Raw, _) => Ok(()),
        (_, Some(CompiledParser::Fields(_))) => {
            Err("como el parser define campos, use field:campo o raw".to_string())
        }
        _ => Ok(()),
    }
}

/// Un equipo sin numero propio usa el `unit_id` de la conexion.
fn check_slaves(
    transport: &Value,
    sources: &[TagSource],
    connection_name: &str,
    issues: &mut Vec<ConfigIssue>,
) {
    // Con `tag_map` explicito el agente no mira los numeros de los equipos.
    let no_units = Map::new();
    let units = match transport["device_unit_map"].as_object() {
        Some(units) if !transport["tag_map"].is_object() => units,
        _ => &no_units,
    };

    let mut invalid: BTreeSet<&str> = units
        .iter()
        .filter(|(_, unit)| !valid_slave(unit))
        .map(|(device, _)| device.as_str())
        .collect();
    for source in sources {
        let unit = if source.unit.is_null() {
            &transport["unit_id"]
        } else {
            source.unit
        };
        if let (false, Some(tag)) = (valid_slave(unit), source.tag) {
            invalid.insert(text(&tag["device_id"]));
        }
    }
    for device in &invalid {
        issues.push(invalid_slave(device));
    }
    for (device, unit) in units.iter().filter(|(_, unit)| valid_slave(unit)) {
        let twin = units
            .iter()
            .find(|(other, other_unit)| *other != device && *other_unit == unit);
        if let Some((other, _)) = twin {
            issues.push(issue(
                "device",
                device,
                "modbus.slave_id",
                format!("El equipo «{device}» tiene el mismo número de esclavo ({unit}) que «{other}» en la conexión {connection_name}."),
            ));
        }
    }
}

pub(super) fn valid_slave(unit: &Value) -> bool {
    unit.as_u64().is_some_and(|unit| (1..=247).contains(&unit))
}

pub(super) fn invalid_slave(device: &str) -> ConfigIssue {
    issue(
        "device",
        device,
        "modbus.slave_id",
        format!("El equipo «{device}» necesita un número de esclavo entero entre 1 y 247."),
    )
}

/// Windows no distingue mayusculas en los puertos, y solo una conexion puede abrir cada uno.
fn check_shared_ports(connections: &[Value], issues: &mut Vec<ConfigIssue>) {
    let ports: Vec<(&Value, &str)> = connections
        .iter()
        .filter(|c| {
            let driver = canonical_driver(text(&c["driver_type"])).unwrap_or_default();
            uses_serial_port(driver, &c["transport"])
        })
        .map(|c| (c, serial_port(&c["transport"])))
        .filter(|(_, port)| !port.is_empty())
        .collect();
    for (i, (connection, port)) in ports.iter().enumerate() {
        let twin = ports
            .iter()
            .enumerate()
            .find(|(j, (_, other))| *j != i && other.eq_ignore_ascii_case(port));
        if let Some((_, (other, _))) = twin {
            issues.push(issue(
                "connection",
                text(&connection["id"]),
                "transport.serial.port",
                format!("La conexión {} usa el puerto {port}, que también usa {}. Un puerto serie admite una sola conexión activa.", label(connection), label(other)),
            ));
        }
    }
}

fn uses_serial_port(driver: &str, transport: &Value) -> bool {
    matches!(driver, "ModbusRTU" | "SerialAscii") && !is_simulated(driver, transport)
}

/// Solo SerialAscii tiene modo simulado.
fn is_simulated(driver: &str, transport: &Value) -> bool {
    driver == "SerialAscii" && transport["mock"]["enabled"] == true
}

/// Los codigos de las conexiones que informarian pesos simulados en vez de los de la balanza.
pub(super) fn simulated_connections(payload: &Value) -> Vec<String> {
    payload["connections"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| {
            let driver = canonical_driver(text(&c["driver_type"])).unwrap_or_default();
            is_simulated(driver, &c["transport"])
        })
        .map(|c| text(&c["id"]).to_string())
        .collect()
}

fn serial_port(transport: &Value) -> &str {
    text(&transport["serial"]["port"]).trim()
}

/// Como el agente: sin la clave, los valores por defecto; `None` si no se puede interpretar.
fn read<T: DeserializeOwned + Default>(transport: &Value, key: &str) -> Option<T> {
    match transport.get(key) {
        None => Some(T::default()),
        Some(value) => T::deserialize(value).ok(),
    }
}

fn issue(entity: &'static str, code: &str, field: &str, message: String) -> ConfigIssue {
    ConfigIssue {
        entity,
        code: code.to_string(),
        field: field.to_string(),
        message,
    }
}

/// Como lo ve la persona en el arbol: el nombre y, si es distinto, el codigo.
fn label(element: &Value) -> String {
    let (code, name) = (text(&element["id"]), text(&element["name"]).trim());
    if name.is_empty() || name == code {
        format!("«{code}»")
    } else {
        format!("«{name}» ({code})")
    }
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tag(id: &str, device: &str, source: &str) -> Value {
        json!({"id": id, "name": id, "device_id": device, "source": source, "enabled": true,
               "value_type": "float", "update_mode": "polling", "interval_ms": 1000,
               "metadata_json": {}})
    }

    fn connection(id: &str, driver: &str, transport: Value, tags: Vec<Value>) -> Value {
        json!({"id": id, "name": id, "driver_type": driver, "timeout_ms": 1500,
               "reconnect_delay_ms": 1000, "max_retries": null, "transport": transport,
               "tags": tags})
    }

    fn payload(connections: Vec<Value>) -> Value {
        json!({"connections": connections, "automations": []})
    }

    fn s7(tags: Vec<Value>) -> Value {
        payload(vec![connection(
            "PLC-TH",
            "S7",
            json!({"host": "192.168.103.249", "slot": 1}),
            tags,
        )])
    }

    fn scale(id: &str, port: &str) -> Value {
        connection(
            id,
            "SerialAscii",
            json!({"serial": {"port": port}}),
            vec![tag(&format!("tag-{id}"), id, "scale:compound")],
        )
    }

    /// Un bus con un tag por equipo, armado como lo hace `payload.rs`.
    fn bus(devices: &[&str], units: Value, extra: Value) -> Value {
        let mut transport = json!({"serial": {"port": "COM10"}, "device_unit_map": units});
        for (key, value) in extra.as_object().expect("extra") {
            transport[key] = value.clone();
        }
        let tags = devices
            .iter()
            .map(|device| tag(&format!("tag-{device}"), device, "hr:0:u16"))
            .collect();
        payload(vec![connection("BUS", "ModbusRTU", transport, tags)])
    }

    #[track_caller]
    fn assert_issues(draft: &Value, expected: &[(&str, &str, &str)]) {
        let issues = validate_payload(draft);
        let got: Vec<_> = issues
            .iter()
            .map(|i| (i.entity, i.code.as_str(), i.field.as_str()))
            .collect();
        assert_eq!(got, expected, "{issues:#?}");
        for issue in &issues {
            assert!(issue.message.contains(&issue.code), "{}", issue.message);
        }
    }

    #[test]
    fn direccion_invalida_para_el_driver() {
        let bad_s7 = s7(vec![
            tag("T1", "TH", "v:8036:f32"),
            tag("T2", "TH", "hr:1:u16"),
        ]);
        assert_issues(&bad_s7, &[("tag", "T2", "source")]);

        let host = json!({"host": "10.0.0.1"});
        let tcp = payload(vec![connection(
            "C",
            "ModbusTCP",
            host,
            vec![tag("T", "D", "hr:100")],
        )]);
        assert_issues(&tcp, &[("tag", "T", "source")]);

        let mut rtu = bus(&["A"], json!({"A": 1}), json!({}));
        rtu["connections"][0]["tags"][0]["source"] = json!("v:1:f32");
        assert_issues(&rtu, &[("tag", "tag-A", "source")]);

        let mut serial = payload(vec![scale("B1", "COM3")]);
        serial["connections"][0]["tags"][0]["source"] = json!("peso");
        assert_issues(&serial, &[("tag", "tag-B1", "source")]);
    }

    #[test]
    fn el_simulador_no_interpreta_la_direccion() {
        let transport = json!({"tag_ids": ["T"]});
        let sim = connection("SIM", "Simulator", transport, vec![tag("T", "D", "sim:1")]);
        assert_issues(&payload(vec![sim]), &[]);
    }

    #[test]
    fn campo_que_no_existe_en_el_parser() {
        let with = |parser: Value, sources: &[&str]| {
            let tags = sources.iter().map(|s| tag(s, "PH", s)).collect();
            let transport = json!({"serial": {"port": "COM3"}, "parser": parser});
            payload(vec![connection("PH", "SerialAscii", transport, tags)])
        };
        let v2 =
            json!({"version": 2, "fields": {"pH": {"regex": r"pH\s+([\d.]+)", "value_group": 1}}});
        // El agente compara los nombres de campo sin distinguir mayusculas.
        assert_issues(&with(v2.clone(), &["field:ph", "FIELD:PH", "raw"]), &[]);
        assert_issues(
            &with(v2.clone(), &["field:x"]),
            &[("tag", "field:x", "source")],
        );
        // Con campos, el agente solo admite `field:` y `raw`.
        assert_issues(
            &with(v2, &["scale:value"]),
            &[("tag", "scale:value", "source")],
        );
        assert_issues(
            &with(json!({}), &["field:ph"]),
            &[("tag", "field:ph", "source")],
        );
    }

    #[test]
    fn tipo_de_valor_y_modo_desconocidos() {
        let mut draft = s7(vec![tag("T1", "TH", "v:0:f32"), tag("T2", "TH", "v:4:f32")]);
        draft["connections"][0]["tags"][0]["value_type"] = json!("decimal");
        draft["connections"][0]["tags"][1]["update_mode"] = json!("nunca");
        assert_issues(
            &draft,
            &[("tag", "T1", "value_type"), ("tag", "T2", "update_mode")],
        );
    }

    #[test]
    fn acepta_los_alias_que_acepta_el_agente() {
        for value_type in ["int", "BOOL", "str", " Float ", "boolean"] {
            for mode in ["onchange", "On_Message", "PollingOnChange", " polling "] {
                let mut draft = s7(vec![tag("T", "TH", "V:8036:REAL")]);
                draft["connections"][0]["tags"][0]["value_type"] = json!(value_type);
                draft["connections"][0]["tags"][0]["update_mode"] = json!(mode);
                assert_issues(&draft, &[]);
            }
        }
        // Sin tipo, modo ni intervalo el agente usa sus valores por defecto.
        let minimal = json!({"id": "T", "name": "T", "device_id": "TH", "source": "v:0:f32"});
        assert_issues(&s7(vec![minimal]), &[]);
    }

    #[test]
    fn intervalo_cero_solo_importa_con_sondeo() {
        for (mode, expected) in [
            ("polling", &[("tag", "T", "interval_ms")][..]),
            ("polling_on_change", &[("tag", "T", "interval_ms")]),
            ("on_change", &[]),
            ("on_message", &[]),
        ] {
            let mut draft = s7(vec![tag("T", "TH", "v:0:f32")]);
            draft["connections"][0]["tags"][0]["update_mode"] = json!(mode);
            draft["connections"][0]["tags"][0]["interval_ms"] = json!(0);
            assert_issues(&draft, expected);
        }
    }

    #[test]
    fn falta_el_host() {
        for driver in ["S7", "ModbusTCP"] {
            for transport in [
                json!({}),
                json!({"host": " "}),
                json!({"host": 5}),
                Value::Null,
            ] {
                let draft = payload(vec![connection("C", driver, transport, vec![])]);
                assert_issues(&draft, &[("connection", "C", "transport.host")]);
            }
        }
    }

    #[test]
    fn falta_el_puerto_serie() {
        let missing = [("connection", "C", "transport.serial.port")];
        let mock = json!({"mock": {"enabled": true, "frames": ["1 g"]}});
        for transport in [
            json!({}),
            json!({"serial": null}),
            json!({"serial": {"port": ""}}),
        ] {
            for driver in ["SerialAscii", "ModbusRTU"] {
                let draft = payload(vec![connection("C", driver, transport.clone(), vec![])]);
                assert_issues(&draft, &missing);
            }
        }
        let mocked = connection("C", "SerialAscii", mock.clone(), vec![]);
        assert_issues(&payload(vec![mocked]), &[]);
        let off = connection(
            "C",
            "SerialAscii",
            json!({"mock": {"enabled": false}}),
            vec![],
        );
        assert_issues(&payload(vec![off]), &missing);
        // El driver ModbusRTU no tiene modo simulado.
        assert_issues(
            &payload(vec![connection("C", "ModbusRTU", mock, vec![])]),
            &missing,
        );
    }

    #[test]
    fn puerto_serie_repetido() {
        let draft = payload(vec![
            scale("B1", "COM3"),
            scale("B2", "com3"),
            scale("B3", "COM4"),
        ]);
        assert_issues(
            &draft,
            &[
                ("connection", "B1", "transport.serial.port"),
                ("connection", "B2", "transport.serial.port"),
            ],
        );
        assert!(validate_payload(&draft)[0].message.contains("B2"));

        // Una conexion simulada no abre el puerto.
        let mut mocked = scale("B2", "COM3");
        mocked["transport"]["mock"] = json!({"enabled": true, "frames": ["1 g"]});
        assert_issues(&payload(vec![scale("B1", "COM3"), mocked]), &[]);
    }

    #[test]
    fn regex_invalida() {
        for (key, value) in [
            ("parser", json!({"regex": "("})),
            (
                "parser",
                json!({"version": 2, "fields": {"x": {"regex": "(", "value_group": 0}}}),
            ),
            ("parser", json!({"version": "dos"})),
            (
                "frame",
                json!({"mode": "block", "start_regex": "(", "end_regex": "FIN"}),
            ),
            ("frame", json!({"mode": "block", "start_regex": "INICIO"})),
        ] {
            let mut conn = scale("B1", "COM3");
            conn["transport"][key] = value;
            assert_issues(&payload(vec![conn]), &[("connection", "B1", key)]);
        }
    }

    #[test]
    fn esclavo_ausente() {
        let draft = bus(&["A", "B"], json!({"A": 1}), json!({}));
        assert_issues(&draft, &[("device", "B", "modbus.slave_id")]);
        // El `unit_id` de la conexion cubre a los equipos sin numero propio.
        assert_issues(
            &bus(&["A", "B"], json!({"A": 1}), json!({"unit_id": 7})),
            &[],
        );
        assert_issues(
            &bus(&["A", "B"], json!({"A": 1}), json!({"unit_id": 0})),
            &[("device", "B", "modbus.slave_id")],
        );
    }

    #[test]
    fn esclavo_fuera_de_rango_o_repetido() {
        let limits = bus(
            &["A", "B", "C", "D"],
            json!({"A": 0, "B": 1, "C": 247, "D": 248}),
            json!({}),
        );
        assert_issues(
            &limits,
            &[
                ("device", "A", "modbus.slave_id"),
                ("device", "D", "modbus.slave_id"),
            ],
        );
        let repeated = bus(&["A", "B", "C"], json!({"A": 5, "B": 5, "C": 6}), json!({}));
        assert_issues(
            &repeated,
            &[
                ("device", "A", "modbus.slave_id"),
                ("device", "B", "modbus.slave_id"),
            ],
        );
    }

    #[test]
    fn el_mismo_esclavo_en_otro_bus_no_se_repite() {
        let mut draft = bus(&["A"], json!({"A": 5}), json!({}));
        let mut other = bus(&["B"], json!({"B": 5}), json!({}))["connections"][0].clone();
        other["id"] = json!("BUS2");
        other["transport"]["serial"]["port"] = json!("COM11");
        draft["connections"]
            .as_array_mut()
            .expect("list")
            .push(other);
        assert_issues(&draft, &[]);
    }

    #[test]
    fn con_tag_map_explicito_el_agente_ignora_las_direcciones_de_los_tags() {
        let mut draft = s7(vec![tag("T", "TH", "sin direccion")]);
        draft["connections"][0]["transport"]["tag_map"] = json!({"T": "v:0:f32"});
        assert_issues(&draft, &[]);
        draft["connections"][0]["transport"]["tag_map"] = json!({"T": "x", "OTRO": "y"});
        assert_issues(
            &draft,
            &[
                ("connection", "PLC-TH", "transport.tag_map"),
                ("connection", "PLC-TH", "transport.tag_map"),
            ],
        );
        // La direccion que falla esta en la conexion; el aviso dice a que tag corresponde.
        draft["connections"][0]["tags"][0]["name"] = json!("Temperatura");
        assert!(validate_payload(&draft)[1]
            .message
            .contains("«Temperatura» (T)"));

        let map = json!({"tag_map": {"tag-A": {"source": "hr:0:u16", "unit_id": 3}}});
        assert_issues(&bus(&["A"], json!({}), map), &[]);
        let map = json!({"tag_map": {"tag-A": "hr:0:u16"}});
        assert_issues(
            &bus(&["A"], json!({"A": 1}), map),
            &[("device", "A", "modbus.slave_id")],
        );
    }

    #[test]
    fn el_agente_distingue_mayusculas_en_el_driver() {
        let host = json!({"host": "10.0.0.1"});
        let draft = payload(vec![connection("C", "modbustcp", host.clone(), vec![])]);
        assert_issues(&draft, &[("connection", "C", "driver_type")]);
        let spaced = connection("C", " ModbusTCP ", host, vec![]);
        assert_issues(&payload(vec![spaced]), &[]);
    }

    #[test]
    fn configuraciones_validas() {
        // La balanza de la migracion 0022.
        let mut weight = tag(
            "tag_cc_in_balatest_01_weight",
            "CC-IN-BALATEST-01",
            "scale:compound",
        );
        weight["value_type"] = json!("string");
        weight["update_mode"] = json!("on_message");
        let scale = connection(
            "CC-IN-BALATEST-01",
            "SerialAscii",
            json!({
                "serial": {"port": "COM3", "baud_rate": 9600, "data_bits": 8, "stop_bits": 1, "parity": "N"},
                "frame": {"mode": "line", "terminator": "\r", "max_len": 128, "read_timeout_ms": 100},
                "parser": {
                    "regex": r"^[[:space:]]*K\*?[[:space:]]*([+-])?[[:space:]]*([0-9]+(?:[.][0-9]+)?)[[:space:]]*([A-Za-z]+)[[:space:]]*$",
                    "sign_group": 1, "value_group": 2, "unit_group": 3
                },
                "read_timeout_ms": 100,
                "tag_map": {"tag_cc_in_balatest_01_weight": "scale:compound"}
            }),
            vec![weight],
        );
        assert_issues(&payload(vec![scale]), &[]);

        let thermo = tag("TH-B01-T", "TH-B01", "v:8036:f32|valid=v:8336:i16=1");
        assert_issues(&s7(vec![thermo]), &[]);

        let tcp = connection(
            "MEDIDOR",
            "ModbusTCP",
            json!({"host": "10.0.0.5", "port": 502, "unit_id": 1}),
            vec![
                tag("V", "M1", "hr:100:i16:0.1"),
                tag("K", "M1", "hr:8:u32:low_first:0.1:0"),
            ],
        );
        assert_issues(&payload(vec![tcp]), &[]);

        assert_issues(&payload(vec![]), &[]);
    }

    /// Archivos con los que el agente arranca hoy.
    #[test]
    fn acepta_los_ejemplos_del_agente() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../edge-agent/config");
        let mut checked = 0;
        for entry in std::fs::read_dir(dir).expect("config dir") {
            let path = entry.expect("entry").path();
            if path.extension().is_some_and(|ext| ext == "json") {
                let raw = std::fs::read_to_string(&path).expect("read");
                let draft: Value = serde_json::from_str(&raw).expect("json");
                assert_eq!(validate_payload(&draft), [], "{}", path.display());
                checked += 1;
            }
        }
        assert!(checked >= 14, "{checked}");
    }
}
