mod common;

use central_server::config::{
    build_payload, ensure_baseline, latest_version, payload_hash, PayloadMode,
};
use common::{
    connect_pg, migration_sql, run_migrations, seed_edge, seed_scale_edge, spawn_api, test_dsn,
    ENROLL_TOKEN,
};
use serde_json::{json, Value};
use tokio_postgres::Client;

const EMPTY_PAYLOAD: &str = r#"{"automations":[],"connections":[]}"#;

async fn setup() -> Option<Client> {
    let dsn = test_dsn()?;
    let db = connect_pg(&dsn).await;
    run_migrations(&db).await;
    Some(db)
}

async fn runtime_config(base: &str, edge: &str) -> Value {
    reqwest::get(format!("{base}/api/edge/config/runtime?edge_id={edge}"))
        .await
        .expect("runtime response")
        .json()
        .await
        .expect("runtime json")
}

async fn edge_id(db: &Client, edge: &str) -> i64 {
    db.query_one("SELECT id FROM edges WHERE edge_code = $1", &[&edge])
        .await
        .expect("edge id")
        .get(0)
}

async fn baseline(db: &mut Client, edge: &str) {
    let id = edge_id(db, edge).await;
    let tx = db.transaction().await.expect("begin");
    ensure_baseline(&tx, id, edge, "tester").await.expect("baseline");
    tx.commit().await.expect("commit");
}

async fn version_count(db: &Client, edge: &str) -> i64 {
    db.query_one(
        "SELECT count(*) FROM edge_config_versions v JOIN edges e ON e.id = v.edge_id
         WHERE e.edge_code = $1",
        &[&edge],
    )
    .await
    .expect("count")
    .get(0)
}

async fn disable_tag(db: &Client, tag: &str) {
    db.execute(
        "UPDATE tags SET metadata_json = metadata_json || '{\"enabled\":false}'::jsonb
         WHERE tag_code = $1",
        &[&tag],
    )
    .await
    .expect("disable tag");
}

fn parse(payload: Option<String>) -> Value {
    serde_json::from_str(&payload.expect("payload")).expect("payload json")
}

/// Segunda conexion ModbusRTU con un equipo y un tag con automatizacion.
async fn add_modbus(db: &Client, edge: &str, suffix: &str) -> (String, String, String) {
    let n = common::nonce();
    let conn = format!("conn-{suffix}-{n}");
    let device = format!("dev-{suffix}-{n}");
    let tag = format!("tag-{suffix}-{n}");
    let canonical = format!("PA01.LN01.AR01.M{}.TG.PV", n % 100_000_000_000_000);
    db.execute(
        "INSERT INTO connections(edge_id, connection_code, name, driver_type, metadata_json)
         SELECT id, $2, $2, 'ModbusRTU',
                '{\"timeouts\":{\"request_timeout_ms\":700,\"max_retries\":3},\"automations\":[{\"id\":\"conn-auto\"}]}'::jsonb
         FROM edges WHERE edge_code = $1",
        &[&edge, &conn],
    )
    .await
    .expect("connection");
    add_modbus_device(db, &conn, &device, 5).await;
    db.execute(
        "INSERT INTO tags(device_id, tag_code, name, value_type, source, metadata_json, tag_code_canonical, display_name)
         SELECT id, $2, $2, 'Float32', 'hr:0:f32', '{\"automations\":[{\"id\":\"tag-auto\"}]}'::jsonb, $3, $2
         FROM devices WHERE device_code = $1",
        &[&device, &tag, &canonical],
    )
    .await
    .expect("tag");
    (conn, device, tag)
}

async fn add_modbus_device(db: &Client, conn: &str, device: &str, slave_id: i32) {
    db.execute(
        "INSERT INTO devices(edge_id, connection_id, device_code, name, driver_type, metadata_json)
         SELECT edge_id, id, $2, $2, 'ModbusRTU',
                jsonb_build_object('modbus', jsonb_build_object('slave_id', $3::int))
         FROM connections WHERE connection_code = $1",
        &[&conn, &device, &slave_id],
    )
    .await
    .expect("device");
}

/// Los bytes que un edge sin versiones publicadas recibia antes de existir las versiones.
#[tokio::test]
async fn sin_versiones_los_bytes_del_payload_son_los_de_siempre() {
    let Some(db) = setup().await else { return };
    let seeded = seed_scale_edge(&db).await;
    let (edge, conn, device, tag) = (&seeded.edge, &seeded.conn, &seeded.device, &seeded.tag);
    let (m_conn, m_device, m_tag) = add_modbus(&db, edge, "rtu").await;
    let base = spawn_api(None).await;

    let expected = r#"{"automations":[{"id":"conn-auto"},{"id":"tag-auto","trigger":{"tag_id":"<mtag>"}}],"connections":[{"driver_type":"SerialAscii","id":"<conn>","max_retries":null,"name":"<conn>","reconnect_delay_ms":1000,"tags":[{"device_id":"<dev>","enabled":true,"id":"<tag>","interval_ms":1000,"metadata_json":{"enabled":true,"update_mode":"on_message"},"name":"<tag>","source":"scale:compound","update_mode":"on_message","value_type":"string"}],"timeout_ms":1500,"transport":{"frame":{"max_len":128,"mode":"line","read_timeout_ms":30,"terminator":"\r"},"parser":{"regex":"^\\s*([+-])?\\s*(\\d+(?:\\.\\d+)?)\\s*([A-Za-z]+)\\s*$","sign_group":1,"unit_group":3,"value_group":2},"read_timeout_ms":30,"serial":{"baud_rate":9600,"data_bits":8,"parity":"N","port":"COM7","stop_bits":1},"tag_map":{"<tag>":"scale:compound"}}},{"driver_type":"ModbusRTU","id":"<mconn>","max_retries":3,"name":"<mconn>","reconnect_delay_ms":1000,"tags":[{"device_id":"<mdev>","enabled":true,"id":"<mtag>","interval_ms":1000,"metadata_json":{"automations":[{"id":"tag-auto"}]},"name":"<mtag>","source":"hr:0:f32","update_mode":"polling","value_type":"float32"}],"timeout_ms":700,"transport":{"device_unit_map":{"<mdev>":5},"serial":{"baud_rate":9600,"data_bits":8,"parity":"N","port":"COM10","stop_bits":1}}}]}"#
        .replace("<conn>", conn)
        .replace("<dev>", device)
        .replace("<tag>", tag)
        .replace("<mconn>", &m_conn)
        .replace("<mdev>", &m_device)
        .replace("<mtag>", &m_tag);

    let runtime = runtime_config(&base, edge).await;
    assert_eq!(runtime["payload_json"].as_str(), Some(expected.as_str()));
}

#[tokio::test]
async fn sin_versiones_el_payload_no_cambia() {
    let Some(db) = setup().await else { return };
    let seeded = seed_scale_edge(&db).await;
    disable_tag(&db, &seeded.tag).await;
    let base = spawn_api(None).await;

    let legacy = build_payload(&db, &seeded.edge, PayloadMode::Legacy)
        .await
        .expect("legacy")
        .expect("payload");
    let runtime = runtime_config(&base, &seeded.edge).await;
    assert_eq!(runtime["payload_json"].as_str(), Some(legacy.as_str()));
    assert_eq!(
        runtime["config_hash"].as_str(),
        Some(payload_hash(&legacy).as_str())
    );
    let tags = &parse(Some(legacy))["connections"][0]["tags"];
    assert_eq!(tags[0]["id"], json!(seeded.tag));
    assert_eq!(tags[0]["enabled"], json!(false));
}

#[tokio::test]
async fn con_version_publicada_ignora_el_borrador() {
    let Some(mut db) = setup().await else { return };
    let seeded = seed_scale_edge(&db).await;
    let published = build_payload(&db, &seeded.edge, PayloadMode::Legacy)
        .await
        .expect("legacy")
        .expect("payload");
    let hash = payload_hash(&published);
    baseline(&mut db, &seeded.edge).await;
    db.execute(
        "UPDATE connections SET name = 'borrador' WHERE connection_code = $1",
        &[&seeded.conn],
    )
    .await
    .expect("rename");
    // Con una version ya guardada no crea otra, aunque el borrador haya cambiado.
    baseline(&mut db, &seeded.edge).await;
    assert_eq!(version_count(&db, &seeded.edge).await, 1);

    let version = latest_version(&db, &seeded.edge)
        .await
        .expect("latest")
        .expect("version");
    assert_eq!(version.version, 1);
    assert_eq!(version.kind, "baseline");
    assert_eq!(version.author, "tester");
    assert_eq!(version.comment, None);
    assert_eq!(version.restart_request_id, None);
    assert_eq!(version.payload_json, published);
    assert_eq!(version.config_hash, hash);

    let base = spawn_api(None).await;
    let http = reqwest::Client::new();
    let enroll: Value = http
        .post(format!("{base}/api/edge/config/enroll"))
        .json(&json!({ "edge_id": seeded.edge, "enrollment_token": ENROLL_TOKEN }))
        .send()
        .await
        .expect("enroll")
        .json()
        .await
        .expect("enroll json");
    assert_eq!(enroll["config_hash"], json!(hash));

    let check: Value = http
        .post(format!("{base}/api/edge/config/check"))
        .json(&json!({
            "edge_id": seeded.edge,
            "enrollment_token": ENROLL_TOKEN,
            "current_config_hash": hash
        }))
        .send()
        .await
        .expect("check")
        .json()
        .await
        .expect("check json");
    assert_eq!(check["target_config_hash"], json!(hash));
    assert_eq!(check["config_changed"], json!(false));

    let runtime = runtime_config(&base, &seeded.edge).await;
    assert_eq!(runtime["config_hash"], json!(hash));
    assert_eq!(runtime["payload_json"], json!(published));

    // Se sirve siempre la de numero mas alto.
    db.execute(
        "INSERT INTO edge_config_versions (edge_id, version, kind, payload_json, config_hash, author)
         VALUES ($1, 2, 'publish', $2, $3, 'tester')",
        &[
            &edge_id(&db, &seeded.edge).await,
            &EMPTY_PAYLOAD,
            &payload_hash(EMPTY_PAYLOAD),
        ],
    )
    .await
    .expect("version 2");
    let runtime = runtime_config(&base, &seeded.edge).await;
    assert_eq!(runtime["payload_json"], json!(EMPTY_PAYLOAD));
}

#[tokio::test]
async fn base_de_edge_sin_conexiones() {
    let Some(mut db) = setup().await else { return };
    let (_, edge) = seed_edge(&db).await;
    assert_eq!(
        build_payload(&db, &edge, PayloadMode::Legacy).await.expect("legacy"),
        None
    );
    assert!(latest_version(&db, &edge).await.expect("latest").is_none());

    baseline(&mut db, &edge).await;

    let version = latest_version(&db, &edge)
        .await
        .expect("latest")
        .expect("version");
    assert_eq!(version.payload_json, EMPTY_PAYLOAD);
    let base = spawn_api(None).await;
    let runtime = runtime_config(&base, &edge).await;
    assert_eq!(runtime["payload_json"], json!(EMPTY_PAYLOAD));
    assert_eq!(runtime["config_hash"], json!(payload_hash(EMPTY_PAYLOAD)));
}

#[tokio::test]
async fn dos_bases_simultaneas_dejan_una_sola_version() {
    let Some(mut first) = setup().await else { return };
    let seeded = seed_scale_edge(&first).await;
    let id = edge_id(&first, &seeded.edge).await;
    let mut second = connect_pg(&test_dsn().expect("dsn")).await;

    let tx = first.transaction().await.expect("begin first");
    ensure_baseline(&tx, id, &seeded.edge, "first")
        .await
        .expect("first baseline");
    let edge = seeded.edge.clone();
    let racing = tokio::spawn(async move {
        let tx = second.transaction().await.expect("begin second");
        ensure_baseline(&tx, id, &edge, "second")
            .await
            .expect("second baseline");
        tx.commit().await.expect("commit second");
    });
    // La segunda no ve la version sin confirmar y queda esperando en el indice unico.
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert!(!racing.is_finished(), "second transaction did not overlap");
    tx.commit().await.expect("commit first");
    racing.await.expect("second task");

    assert_eq!(version_count(&first, &seeded.edge).await, 1);
    let version = latest_version(&first, &seeded.edge)
        .await
        .expect("latest")
        .expect("version");
    assert_eq!(version.author, "first");
}

#[tokio::test]
async fn modo_borrador_omite_desactivados() {
    let Some(db) = setup().await else { return };
    let seeded = seed_scale_edge(&db).await;
    disable_tag(&db, &seeded.tag).await;
    let (m_conn, m_device, m_tag) = add_modbus(&db, &seeded.edge, "rtu").await;
    let off_device = format!("dev-off-{}", common::nonce());
    add_modbus_device(&db, &m_conn, &off_device, 6).await;
    let off_tag = format!("tag-off-{}", common::nonce());
    db.execute(
        "INSERT INTO tags(device_id, tag_code, name, value_type, source, metadata_json, tag_code_canonical, display_name)
         SELECT id, $2, $2, 'Float32', 'hr:2:f32', '{\"automations\":[{\"id\":\"off-auto\"}]}'::jsonb, $3, $2
         FROM devices WHERE device_code = $1",
        &[&off_device, &off_tag, &format!("PA01.LN01.AR01.O{}.TG.PV", common::nonce() % 100_000_000_000_000)],
    )
    .await
    .expect("tag of disabled device");
    db.execute("UPDATE devices SET enabled = FALSE WHERE device_code = $1", &[&off_device])
        .await
        .expect("disable device");
    let (off_conn, _, _) = add_modbus(&db, &seeded.edge, "gone").await;
    db.execute("UPDATE connections SET enabled = FALSE WHERE connection_code = $1", &[&off_conn])
        .await
        .expect("disable connection");

    let legacy = parse(
        build_payload(&db, &seeded.edge, PayloadMode::Legacy)
            .await
            .expect("legacy"),
    );
    assert_eq!(legacy["connections"].as_array().map(Vec::len), Some(3));
    assert_eq!(
        legacy["connections"][1]["transport"]["device_unit_map"][&off_device],
        json!(6)
    );

    let draft = parse(
        build_payload(&db, &seeded.edge, PayloadMode::Draft)
            .await
            .expect("draft"),
    );
    let connections = draft["connections"].as_array().expect("connections");
    assert_eq!(connections.len(), 2);
    assert_eq!(connections[0]["id"], json!(seeded.conn));
    assert_eq!(connections[0]["tags"], json!([]));
    assert_eq!(connections[0]["transport"]["tag_map"], json!({}));
    assert_eq!(connections[1]["id"], json!(m_conn));
    assert_eq!(
        connections[1]["transport"]["device_unit_map"],
        json!({ m_device: 5 })
    );
    assert_eq!(connections[1]["tags"].as_array().map(Vec::len), Some(1));
    assert_eq!(connections[1]["tags"][0]["id"], json!(m_tag));
    // Ni la conexion desactivada ni el equipo desactivado aportan automatizaciones.
    let automations: Vec<&str> = draft["automations"]
        .as_array()
        .expect("automations")
        .iter()
        .filter_map(|a| a["id"].as_str())
        .collect();
    assert_eq!(automations, ["conn-auto", "tag-auto"]);
}

#[tokio::test]
async fn migracion_reaplicable() {
    let Some(db) = setup().await else { return };
    let sql = migration_sql("0024_config_publishing.sql");
    db.batch_execute(&sql).await.expect("first run");
    db.batch_execute(&sql).await.expect("second run");
}
