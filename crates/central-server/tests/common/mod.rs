//! Utilidades compartidas por los tests que necesitan Postgres.
//! Cada binario de test usa solo una parte, de ahi el `allow`.
#![allow(dead_code)]

use central_server::api::{run_api_server, ApiState, EdgeConfigSettings};
use central_server::config::ConfigEditSettings;
use central_server::edge_control::EdgeWaiters;
use std::net::TcpListener;
use std::sync::Arc;
use tokio_postgres::config::Host;
use tokio_postgres::{Client, NoTls};

pub const ENROLL_TOKEN: &str = "test-token";

/// Los tests aplican migraciones e insertan filas: solo corren contra la base
/// desechable local (puerto 45433), nunca contra la que apunte el entorno.
pub fn is_disposable_test_dsn(dsn: &str) -> bool {
    let Ok(config) = dsn.parse::<tokio_postgres::Config>() else {
        return false;
    };
    let local_hosts = !config.get_hosts().is_empty()
        && config
            .get_hosts()
            .iter()
            .all(|h| matches!(h, Host::Tcp(name) if name == "127.0.0.1" || name == "localhost"));
    // hostaddr tiene prioridad sobre host al conectar, por eso no se admite.
    local_hosts && config.get_hostaddrs().is_empty() && config.get_ports() == [45433]
}

pub fn test_dsn() -> Option<String> {
    match std::env::var("CENTRAL_PG_DSN") {
        Ok(v) if is_disposable_test_dsn(&v) => Some(v),
        _ => {
            eprintln!("SKIPPED: CENTRAL_PG_DSN is not the disposable database on port 45433");
            None
        }
    }
}

pub async fn connect_pg(dsn: &str) -> Client {
    let (client, connection) = tokio_postgres::connect(dsn, NoTls)
        .await
        .expect("pg connect");
    tokio::spawn(async move {
        let _ = connection.await;
    });
    client
}

pub fn migration_sql(file: &str) -> String {
    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(base.join("migrations").join(file)).expect("read migration file")
}

pub async fn run_migrations(client: &Client) {
    client
        .batch_execute("SELECT pg_advisory_lock(86234105);")
        .await
        .expect("migration lock");
    for file in [
        "0001_core_postgres.sql",
        "0003_tag_naming_governance.sql",
        "0005_fix_tag_naming_constraint_regex.sql",
        "0006_context_hierarchy.sql",
        "0009_operational_events.sql",
        "0010_connection_domain_state.sql",
        "0011_device_domain_state.sql",
        "0012_edges_metadata_json.sql",
        "0016_telemetry_received_at.sql",
        "0020_edge_control_command.sql",
        "0023_diagrams_and_tag_limits.sql",
        "0024_config_publishing.sql",
    ] {
        client
            .batch_execute(&migration_sql(file))
            .await
            .expect("apply migration");
    }
    client
        .batch_execute("SELECT pg_advisory_unlock(86234105);")
        .await
        .expect("migration unlock");
}

pub fn free_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.local_addr().expect("addr").port()
}

pub async fn wait_health(base: &str) {
    let client = reqwest::Client::new();
    for _ in 0..50 {
        if let Ok(resp) = client.get(format!("{}/health/live", base)).send().await {
            if resp.status().is_success() {
                return;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
    panic!("api health timeout");
}

/// Levanta la API contra la base de pruebas y devuelve su URL base. Sin `edit_key`, la edicion
/// del catalogo queda deshabilitada.
pub async fn spawn_api(edit_key: Option<&str>) -> String {
    spawn_api_waiting(edit_key, std::time::Duration::from_millis(50)).await
}

/// Como `spawn_api`, eligiendo cuanto queda abierta la consulta del supervisor.
pub async fn spawn_api_waiting(
    edit_key: Option<&str>,
    control_wait: std::time::Duration,
) -> String {
    let dsn = test_dsn().expect("disposable test database");
    let bind = format!("127.0.0.1:{}", free_port());
    let state = ApiState {
        client: Arc::new(connect_pg(&dsn).await),
        edge_cfg: EdgeConfigSettings {
            enroll_token: ENROLL_TOKEN.to_string(),
            signing_secret: "test-secret".to_string(),
            signing_key_id: "v1".to_string(),
            runtime_config_path: "crates/edge-agent/config/bootstrap.example.json".to_string(),
        },
        mqtt_cmd: None,
        waiters: EdgeWaiters::new(),
        control_wait,
        config: ConfigEditSettings {
            dsn: Some(dsn),
            edit_key: edit_key.map(str::to_string),
        },
    };
    let base = format!("http://{}", bind);
    tokio::spawn(async move {
        let _ = run_api_server(state, &bind).await;
    });
    wait_health(&base).await;
    base
}

/// Sufijo irrepetible: los tests comparten base y deben poder repetirse sin limpiarla.
pub fn nonce() -> i64 {
    chrono::Utc::now().timestamp_nanos_opt().expect("timestamp") / 100
}

pub struct SeededEdge {
    pub site: String,
    pub edge: String,
    pub conn: String,
    pub device: String,
    pub tag: String,
}

/// Un sitio y un edge sin conexiones; devuelve (site_code, edge_code).
pub async fn seed_edge(client: &Client) -> (String, String) {
    let n = nonce();
    let site = format!("cfg-site-{n}");
    let edge = format!("cfg-edge-{n}");
    client
        .execute(
            "INSERT INTO sites(code,name,timezone) VALUES ($1,$1,'UTC')",
            &[&site],
        )
        .await
        .expect("site");
    client
        .execute(
            "INSERT INTO edges(site_id,edge_code,name,status)
             SELECT id,$2,$2,'online' FROM sites WHERE code=$1",
            &[&site, &edge],
        )
        .await
        .expect("edge");
    (site, edge)
}

/// Un edge con una balanza serie: una conexion, un equipo y un tag.
pub async fn seed_scale_edge(client: &Client) -> SeededEdge {
    let (site, edge) = seed_edge(client).await;
    let n = nonce();
    let conn = format!("conn-cfg-{n}");
    let device = format!("dev-cfg-{n}");
    let tag = format!("tag-cfg-{n}");
    let canonical = format!("PA01.LN01.AR01.D{}.TG.PV", n % 100_000_000_000_000);

    client
        .execute(
            "INSERT INTO connections(edge_id, connection_code, name, driver_type, metadata_json)
             SELECT id, $2, $2, 'SerialAscii',
                    '{\"transport\":{\"serial\":{\"port\":\"COM7\",\"baud_rate\":9600,\"data_bits\":8,\"stop_bits\":1,\"parity\":\"N\"}},\"frame\":{\"mode\":\"line\",\"terminator\":\"\\r\",\"max_len\":128,\"read_timeout_ms\":30},\"parser\":{\"regex\":\"^\\\\s*([+-])?\\\\s*(\\\\d+(?:\\\\.\\\\d+)?)\\\\s*([A-Za-z]+)\\\\s*$\",\"sign_group\":1,\"value_group\":2,\"unit_group\":3}}'::jsonb
             FROM edges WHERE edge_code = $1",
            &[&edge, &conn],
        )
        .await
        .expect("connection");
    client
        .execute(
            "INSERT INTO devices(edge_id, connection_id, device_code, name, driver_type, metadata_json)
             SELECT edge_id, id, $2, $2, 'SerialAscii', '{}'::jsonb
             FROM connections WHERE connection_code = $1",
            &[&conn, &device],
        )
        .await
        .expect("device");
    client
        .execute(
            "INSERT INTO tags(device_id, tag_code, name, value_type, source, unit, metadata_json, tag_code_canonical, display_name, aliases_json)
             SELECT id, $2, $2, 'string', 'scale:compound', 'g',
                    '{\"update_mode\":\"on_message\",\"enabled\":true}'::jsonb, $3, $2, '[]'::jsonb
             FROM devices WHERE device_code = $1",
            &[&device, &tag, &canonical],
        )
        .await
        .expect("tag");

    SeededEdge {
        site,
        edge,
        conn,
        device,
        tag,
    }
}
