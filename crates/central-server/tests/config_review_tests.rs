mod common;

use central_server::config::{build_payload, payload_hash, validate_payload, PayloadMode};
use common::{
    connect_pg, migration_sql, nonce, run_migrations, seed_edge, seed_scale_edge, spawn_api,
    test_dsn,
};
use reqwest::Method;
use serde_json::{json, Value};
use tokio_postgres::Client;

const KEY: &str = "clave-de-prueba";

async fn setup() -> Option<(Client, String)> {
    let dsn = test_dsn()?;
    let db = connect_pg(&dsn).await;
    run_migrations(&db).await;
    Some((db, spawn_api(Some(KEY)).await))
}

async fn get(base: &str, path: &str) -> (u16, Value) {
    let resp = reqwest::get(format!("{base}/api/config/edges/{path}"))
        .await
        .expect("response");
    (resp.status().as_u16(), resp.json().await.expect("json"))
}

/// Sin clave de edicion: revisar es una lectura.
async fn review(base: &str, edge: &str) -> Value {
    let (status, body) = get(base, &format!("{edge}/review")).await;
    assert_eq!(status, 200, "{body}");
    body
}

async fn write(base: &str, method: Method, path: &str, body: Value) {
    let resp = reqwest::Client::new()
        .request(method, format!("{base}/api/config/edges/{path}"))
        .header("x-config-key", KEY)
        .header("x-config-operator", "Ana")
        .json(&body)
        .send()
        .await
        .expect("response");
    assert!(
        resp.status().is_success(),
        "{}",
        resp.text().await.expect("body")
    );
}

async fn draft_hash(db: &Client, edge: &str) -> String {
    let draft = build_payload(db, edge, PayloadMode::Draft)
        .await
        .expect("draft");
    payload_hash(&draft.expect("connections"))
}

async fn count_versions(db: &Client, edge: &str) -> i64 {
    db.query_one(
        "SELECT count(*) FROM edge_config_versions v JOIN edges e ON e.id = v.edge_id
         WHERE e.edge_code = $1",
        &[&edge],
    )
    .await
    .expect("count")
    .get(0)
}

#[tokio::test]
async fn editar_el_nombre_de_un_tag_es_un_solo_cambio() {
    let Some((db, base)) = setup().await else {
        return;
    };
    let s = seed_scale_edge(&db).await;
    let (_, tree) = get(&base, &s.edge).await;
    let revision = &tree["connections"][0]["devices"][0]["tags"][0]["revision"];
    let path = format!("{}/tags/{}", s.edge, s.tag);
    write(
        &base,
        Method::PATCH,
        &path,
        json!({"revision": revision, "name": "Peso neto"}),
    )
    .await;

    assert_eq!(
        review(&base, &s.edge).await,
        json!({
            "draft_hash": draft_hash(&db, &s.edge).await,
            "base_version": 1,
            "changes": [{
                "entity": "tag",
                "code": s.tag,
                "kind": "changed",
                "fields": [{"path": "name", "before": s.tag, "after": "Peso neto"}]
            }],
            "issues": [],
            "simulated": []
        })
    );
}

#[tokio::test]
async fn sin_versiones_compara_con_lo_que_el_edge_recibe_hoy() {
    let Some((db, base)) = setup().await else {
        return;
    };
    let s = seed_scale_edge(&db).await;
    let body = review(&base, &s.edge).await;
    assert_eq!(body["base_version"], Value::Null);
    assert_eq!(body["changes"], json!([]));
    assert_eq!(body["issues"], json!([]));
    assert_eq!(count_versions(&db, &s.edge).await, 0, "revisar no escribe");

    // Un tag desactivado se sigue enviando hoy, y dejaria de enviarse al publicar.
    db.execute(
        "UPDATE tags SET metadata_json = metadata_json || '{\"enabled\":false}' WHERE tag_code = $1",
        &[&s.tag],
    )
    .await
    .expect("disable");
    let changes = review(&base, &s.edge).await["changes"].clone();
    let kinds: Vec<_> = changes
        .as_array()
        .expect("changes")
        .iter()
        .map(|c| (c["entity"].as_str().unwrap(), c["kind"].as_str().unwrap()))
        .collect();
    assert_eq!(kinds, [("device", "removed"), ("tag", "removed")]);
}

#[tokio::test]
async fn edge_sin_conexiones_y_edge_desconocido() {
    let Some((db, base)) = setup().await else {
        return;
    };
    let (_, edge) = seed_edge(&db).await;
    assert_eq!(
        review(&base, &edge).await,
        json!({
            "draft_hash": payload_hash(r#"{"automations":[],"connections":[]}"#),
            "base_version": null,
            "changes": [],
            "issues": [],
            "simulated": []
        })
    );
    let (status, body) = get(&base, "no-existe/review").await;
    assert_eq!(
        (status, body["code"].as_str()),
        (404, Some("edge_not_found"))
    );
}

#[tokio::test]
async fn la_version_vigente_ilegible_no_se_toma_por_vacia() {
    let Some((db, base)) = setup().await else {
        return;
    };
    let s = seed_scale_edge(&db).await;
    for (version, payload) in [(1, "no es json"), (2, "{}")] {
        db.execute(
            "INSERT INTO edge_config_versions(edge_id, version, kind, payload_json, config_hash, author)
             SELECT id, $2, 'publish', $3, 'x', 'Ana' FROM edges WHERE edge_code = $1",
            &[&s.edge, &version, &payload],
        )
        .await
        .expect("version");
        let (status, body) = get(&base, &format!("{}/review", s.edge)).await;
        assert_eq!(
            (status, body["code"].as_str()),
            (500, Some("internal")),
            "{payload}"
        );
    }
}

/// `payload.rs` completa COM10 cuando falta el puerto de un bus: sin mirar el catalogo la falta
/// pasaria inadvertida, y chocaria con quien si usa COM10.
#[tokio::test]
async fn bus_sin_puerto_en_el_catalogo() {
    let Some((db, base)) = setup().await else {
        return;
    };
    let (_, edge) = seed_edge(&db).await;
    let n = nonce();
    let codes = ["sin-puerto", "legado", "real", "apagada"].map(|c| format!("{c}-{n}"));
    for (code, metadata, enabled) in [
        (&codes[0], json!({"protocol": {"request_retries": 2}}), true),
        (&codes[1], json!({"serial": {"port": "COM5"}}), true),
        (
            &codes[2],
            json!({"transport": {"serial": {"port": "COM10"}}}),
            true,
        ),
        (&codes[3], json!({}), false),
    ] {
        db.execute(
            "INSERT INTO connections(edge_id, connection_code, name, driver_type, metadata_json, enabled)
             SELECT id, $2, $2, 'ModbusRTU', $3, $4 FROM edges WHERE edge_code = $1",
            &[&edge, code, &metadata, &enabled],
        )
        .await
        .expect("connection");
    }

    let body = review(&base, &edge).await;
    let issues = body["issues"].as_array().expect("issues");
    assert_eq!(issues.len(), 1, "{issues:#?}");
    assert_eq!(issues[0]["entity"], "connection");
    assert_eq!(issues[0]["code"], codes[0].as_str());
    assert_eq!(issues[0]["field"], "transport.serial.port");
    assert!(issues[0]["message"]
        .as_str()
        .expect("message")
        .contains(&codes[0]));
    assert_eq!(body["draft_hash"], draft_hash(&db, &edge).await);
}

/// Todo lo que las migraciones cargan funciona hoy: ningun aviso puede impedir publicarlo.
#[tokio::test]
async fn las_conexiones_de_las_migraciones_no_dan_avisos() {
    let Some((mut db, _)) = setup().await else {
        return;
    };
    // Se deshace al final: las semillas usan codigos fijos.
    let tx = db.transaction().await.expect("begin");
    tx.batch_execute(
        "CREATE TEMP TABLE telemetry_samples(tag_id BIGINT) ON COMMIT DROP;
         INSERT INTO sites(code,name,timezone) VALUES ('plant-a','Plant A','UTC') ON CONFLICT DO NOTHING;
         INSERT INTO edges(site_id,edge_code,name,status)
         SELECT id, 'lcc01', 'lcc01', 'online' FROM sites WHERE code = 'plant-a';",
    )
    .await
    .expect("prepare");
    for file in [
        "0004_dev_seed_minimal_catalog.sql",
        "0008_dev_seed_sim20_multi_area.sql",
        "0013_scale_manual_config_in_catalog.sql",
        "0014_dev_seed_modbus_rtu_com10_multi_slave.sql",
        "0015_dev_seed_minimal_three_edges.sql",
        "0017_printer_device_command_and_negative_trigger.sql",
        "0019_lcc01_bala18_25_com6.sql",
        "0022_prd01_scale_test_com3.sql",
    ] {
        if let Err(e) = tx.batch_execute(&migration_sql(file)).await {
            panic!("{file}: {e:?}");
        }
    }

    let edges = tx
        .query(
            "SELECT e.edge_code FROM edges e JOIN sites s ON s.id = e.site_id
             WHERE s.code = 'plant-a' ORDER BY e.id",
            &[],
        )
        .await
        .expect("edges");
    let mut seen = Vec::new();
    for row in &edges {
        let edge: String = row.get(0);
        for mode in [PayloadMode::Legacy, PayloadMode::Draft] {
            let Some(payload) = build_payload(&tx, &edge, mode).await.expect("payload") else {
                continue;
            };
            let payload: Value = serde_json::from_str(&payload).expect("json");
            assert_eq!(validate_payload(&payload), [], "{edge} {mode:?}");
            if mode == PayloadMode::Draft {
                for connection in payload["connections"].as_array().expect("connections") {
                    let tags = connection["tags"].as_array().expect("tags").len();
                    seen.push((
                        edge.clone(),
                        connection["id"].as_str().unwrap().to_string(),
                        tags,
                    ));
                }
            }
        }
    }
    seen.sort();
    let seen: Vec<_> = seen
        .iter()
        .map(|(e, c, n)| (e.as_str(), c.as_str(), *n))
        .collect();
    assert_eq!(
        seen,
        [
            ("edge-01", "conn_modbus_rtu_com10_1", 5),
            ("edge-01", "conn_scale_rs232_manual_1", 1),
            ("edge-com-01", "conn_scale_rs232_manual_1", 1),
            ("edge-modbus-01", "conn_modbus_rtu_com10_1", 5),
            ("edge-sim-01", "conn_sim_1", 1),
            ("lcc01", "CC-IN-BALA18-25", 1),
            ("prd01", "CC-IN-BALATEST-01", 1),
        ]
    );
    tx.rollback().await.expect("rollback");
}

/// `payload.rs` descarta un esclavo que no es un entero de 0 a 255: con `unit_id` en la conexion
/// el equipo registraria, sin aviso, las lecturas de otro esclavo.
#[tokio::test]
async fn esclavo_invalido_en_el_catalogo() {
    let Some((db, base)) = setup().await else {
        return;
    };
    let (_, edge) = seed_edge(&db).await;
    let n = nonce();
    for (code, protocol, port, enabled) in [
        ("con-unidad", json!({"unit_id": 7}), "COM1", true),
        ("sin-unidad", json!({}), "COM2", true),
        ("apagada", json!({"unit_id": 7}), "COM3", false),
    ] {
        db.execute(
            "INSERT INTO connections(edge_id, connection_code, name, driver_type, metadata_json, enabled)
             SELECT id, $2, $2, 'ModbusRTU', $3, $4 FROM edges WHERE edge_code = $1",
            &[
                &edge,
                &format!("{code}-{n}"),
                &json!({"transport": {"serial": {"port": port}}, "protocol": protocol}),
                &enabled,
            ],
        )
        .await
        .expect("connection");
    }
    for (code, connection, modbus, enabled) in [
        ("a-300", "con-unidad", json!({"slave_id": 300}), true),
        ("b-texto", "con-unidad", json!({"slave_id": "5"}), true),
        ("c-cero", "con-unidad", json!({"slave_id": 0}), true),
        ("d-valido", "con-unidad", json!({"slave_id": 247}), true),
        ("e-ausente", "con-unidad", json!({}), true),
        ("f-null", "con-unidad", json!({"slave_id": null}), true),
        ("g-apagado", "con-unidad", json!({"slave_id": 300}), false),
        ("h-300", "sin-unidad", json!({"slave_id": 300}), true),
        ("i-300", "apagada", json!({"slave_id": 300}), true),
    ] {
        let device = format!("{code}-{n}");
        db.execute(
            "INSERT INTO devices(edge_id, connection_id, device_code, name, driver_type, metadata_json, enabled)
             SELECT edge_id, id, $2, $2, 'ModbusRTU', $3, $4 FROM connections WHERE connection_code = $1",
            &[
                &format!("{connection}-{n}"),
                &device,
                &json!({"modbus": modbus}),
                &enabled,
            ],
        )
        .await
        .expect("device");
        db.execute(
            "INSERT INTO tags(device_id, tag_code, name, value_type, source, metadata_json, tag_code_canonical, display_name, aliases_json)
             SELECT id, 'tag-' || $1, $1, 'integer', 'hr:0:u16', '{}', $2, $1, '[]' FROM devices WHERE device_code = $1",
            &[&device, &format!("PA01.LN01.AR01.S{}.TG.PV", nonce() % 100_000_000_000_000)],
        )
        .await
        .expect("tag");
    }

    let body = review(&base, &edge).await;
    let mut issues: Vec<_> = body["issues"]
        .as_array()
        .expect("issues")
        .iter()
        .map(|i| ["entity", "code", "field"].map(|key| i[key].as_str().unwrap().to_string()))
        .collect();
    issues.sort();
    let expected = ["a-300", "b-texto", "c-cero", "h-300"].map(|code| {
        [
            "device".into(),
            format!("{code}-{n}"),
            "modbus.slave_id".into(),
        ]
    });
    assert_eq!(issues, expected, "{body:#}");
    assert_eq!(body["draft_hash"], draft_hash(&db, &edge).await);
}

/// El modo simulado olvidado en una balanza real se nombra aunque no aparezca como error.
#[tokio::test]
async fn nombra_las_conexiones_con_pesos_simulados() {
    let Some((db, base)) = setup().await else {
        return;
    };
    let s = seed_scale_edge(&db).await;
    let set = |driver: &'static str, enabled: bool, mock: Value| {
        let (db, edge) = (&db, &s.edge);
        async move {
            db.execute(
                "UPDATE connections SET driver_type = $2, enabled = $3,
                        metadata_json = jsonb_set(metadata_json, '{transport,mock}', $4)
                 WHERE edge_id = (SELECT id FROM edges WHERE edge_code = $1)",
                &[edge, &driver, &enabled, &mock],
            )
            .await
            .expect("mock");
        }
    };
    let on = json!({"enabled": true, "frames": ["1 g"]});
    let simulated = || async { review(&base, &s.edge).await["simulated"].clone() };
    assert_eq!(simulated().await, json!([]));

    set("SerialAscii", true, on.clone()).await;
    assert_eq!(simulated().await, json!([s.conn]));
    assert_eq!(count_versions(&db, &s.edge).await, 0);

    set("SerialAscii", true, json!({"enabled": false, "frames": ["1 g"]})).await;
    assert_eq!(simulated().await, json!([]));
    // Una conexion desactivada no se publica, y los demas drivers ignoran `mock`.
    set("SerialAscii", false, on.clone()).await;
    assert_eq!(simulated().await, json!([]));
    set("ModbusRTU", true, on).await;
    assert_eq!(simulated().await, json!([]));
}
