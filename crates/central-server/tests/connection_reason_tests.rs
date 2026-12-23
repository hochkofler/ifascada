use central_server::messages::ConnectionStateMessage;
use central_server::persistence::postgres::PostgresCentralPersistence;
use central_server::persistence::CentralPersistence;
use tokio_postgres::config::Host;
use tokio_postgres::{Client, NoTls};

/// Este test aplica migraciones e inserta filas: solo corre contra la base
/// desechable local (puerto 45433), nunca contra la que apunte el entorno.
fn is_disposable_test_dsn(dsn: &str) -> bool {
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

#[test]
fn reason_test_only_accepts_the_disposable_database() {
    assert!(is_disposable_test_dsn(
        "host=127.0.0.1 port=45433 user=postgres password=postgres dbname=postgres"
    ));
    assert!(is_disposable_test_dsn(
        "postgres://postgres:postgres@localhost:45433/postgres"
    ));
    assert!(!is_disposable_test_dsn("host=10.0.0.5 port=45433 user=postgres"));
    assert!(!is_disposable_test_dsn("host=127.0.0.1 port=5432 user=postgres"));
    assert!(!is_disposable_test_dsn("host=127.0.0.1 user=postgres"));
    assert!(!is_disposable_test_dsn(
        "host=localhost hostaddr=10.0.0.5 port=45433 user=postgres"
    ));
}

async fn connect_pg(dsn: &str) -> Client {
    let (client, connection) = tokio_postgres::connect(dsn, NoTls)
        .await
        .expect("pg connect");
    tokio::spawn(async move {
        let _ = connection.await;
    });
    client
}

async fn run_migrations(client: &Client) {
    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    client
        .batch_execute("SELECT pg_advisory_lock(86234101);")
        .await
        .expect("migration lock");
    for file in [
        "migrations/0001_core_postgres.sql",
        "migrations/0003_tag_naming_governance.sql",
        "migrations/0005_fix_tag_naming_constraint_regex.sql",
        "migrations/0006_context_hierarchy.sql",
        "migrations/0009_operational_events.sql",
        "migrations/0010_connection_domain_state.sql",
        "migrations/0011_device_domain_state.sql",
        "migrations/0012_edges_metadata_json.sql",
        "migrations/0016_telemetry_received_at.sql",
    ] {
        let sql = std::fs::read_to_string(base.join(file)).expect("read migration file");
        client.batch_execute(&sql).await.expect("apply migration");
    }
    client
        .batch_execute("SELECT pg_advisory_unlock(86234101);")
        .await
        .expect("migration unlock");
}

#[tokio::test]
async fn connection_failure_reason_is_kept_until_connected() {
    let dsn = match std::env::var("CENTRAL_PG_DSN") {
        Ok(v) if is_disposable_test_dsn(&v) => v,
        _ => {
            eprintln!("SKIPPED: CENTRAL_PG_DSN is not the disposable database on port 45433");
            return;
        }
    };
    let client = connect_pg(&dsn).await;
    run_migrations(&client).await;

    let nonce = chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0);
    let site = format!("cr-site-{}", nonce);
    let edge = format!("cr-edge-{}", nonce);
    let conn = "conn-reason-1";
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

    let persistence = PostgresCentralPersistence::connect(&dsn)
        .await
        .expect("postgres persistence");
    let ts = chrono::Utc::now();
    let steps = [
        ("Failed", Some("COM3: access denied"), Some("COM3: access denied")),
        ("Connecting", None, Some("COM3: access denied")),
        ("Connected", None, None),
    ];
    for (i, (state, sent, expected)) in steps.into_iter().enumerate() {
        persistence
            .insert_connection_state(
                &site,
                &edge,
                &ConnectionStateMessage {
                    schema_version: 1,
                    source: "edge/test".to_string(),
                    connection_id: conn.to_string(),
                    state: state.to_string(),
                    reason: sent.map(str::to_string),
                    timestamp: ts + chrono::Duration::seconds(i as i64),
                },
            )
            .await
            .expect("insert connection state");

        let stored: Option<String> = client
            .query_one(
                "SELECT ccs.reason
                 FROM connection_current_state ccs
                 JOIN connections c ON c.id = ccs.connection_id
                 JOIN edges e ON e.id = c.edge_id
                 WHERE e.edge_code = $1 AND c.connection_code = $2",
                &[&edge, &conn],
            )
            .await
            .expect("current state")
            .get(0);
        assert_eq!(stored.as_deref(), expected, "after state {state}");
    }
}
