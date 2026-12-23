use central_server::api::{run_api_server, ApiState, EdgeConfigSettings};
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::net::TcpListener;
use std::sync::Arc;
use tokio_postgres::{Client, NoTls};

async fn connect_pg(dsn: &str) -> Client {
    let (client, connection) = tokio_postgres::connect(dsn, NoTls).await.expect("pg connect");
    tokio::spawn(async move {
        let _ = connection.await;
    });
    client
}

async fn run_migrations(client: &Client) {
    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    client.batch_execute("SELECT pg_advisory_lock(86234101);").await.expect("migration lock");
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
        "migrations/0023_diagrams_and_tag_limits.sql",
    ] {
        let sql = std::fs::read_to_string(base.join(file)).expect("read migration file");
        client.batch_execute(&sql).await.expect("apply migration");
    }
    client.batch_execute("SELECT pg_advisory_unlock(86234101);").await.expect("unlock");
}

/// Levanta la API sobre un sitio nuevo con dos devices que comparten `tag_code`.
async fn setup(label: &str) -> Option<(String, String)> {
    let dsn = std::env::var("CENTRAL_PG_DSN").ok()?;
    let pg = connect_pg(&dsn).await;
    run_migrations(&pg).await;
    let nonce = chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0);
    let site = format!("dia-{label}-{nonce}");
    pg.batch_execute(&format!(
        "INSERT INTO sites(code,name) VALUES ('{site}','S');
         INSERT INTO edges(site_id,edge_code,name) SELECT id,'e1','E' FROM sites WHERE code='{site}';
         INSERT INTO devices(edge_id,device_code,name,driver_type)
           SELECT e.id, d, d, 'S7' FROM edges e JOIN sites s ON s.id=e.site_id,
           unnest(ARRAY['d1','d2']) d WHERE s.code='{site}';
         INSERT INTO tags(device_id,tag_code,name,value_type,source,unit,tag_code_canonical,display_name)
           SELECT d.id,'temp_c','Temp','f64','x','°C',
                  'SITE.LINE.AREA.EQUIP.D' || lpad(d.id::text,7,'0') || '.PV','Temp' FROM devices d JOIN edges e ON e.id=d.edge_id
           JOIN sites s ON s.id=e.site_id WHERE s.code='{site}';
         INSERT INTO tag_current_state(tag_id,ts,value_json,quality_json,source)
           SELECT t.id, NOW(), '21.5'::jsonb, '{{\"status\":\"Good\"}}'::jsonb, 'x' FROM tags t
           JOIN devices d ON d.id=t.device_id JOIN edges e ON e.id=d.edge_id
           JOIN sites s ON s.id=e.site_id WHERE s.code='{site}';"
    ))
    .await
    .expect("catalog");

    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let bind = format!("127.0.0.1:{port}");
    let state = ApiState {
        client: Arc::new(connect_pg(&dsn).await),
        edge_cfg: EdgeConfigSettings {
            enroll_token: "t".into(),
            signing_secret: "s".into(),
            signing_key_id: "v1".into(),
            runtime_config_path: "unused".into(),
        },
        mqtt_cmd: None,
        waiters: central_server::edge_control::EdgeWaiters::new(),
        control_wait: std::time::Duration::from_millis(50),
        config: Default::default(),
    };
    let base = format!("http://{bind}");
    tokio::spawn(async move {
        let _ = run_api_server(state, &bind).await;
    });
    for _ in 0..50 {
        if reqwest::get(format!("{base}/health/live")).await.is_ok() {
            return Some((base, site));
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("api health timeout");
}

fn definition() -> Value {
    json!({"schema": 1, "width": 1600, "height": 900,
           "elements": [{"id": "a", "type": "tipo_futuro", "x": 1, "extra": {"k": true}}]})
}

#[tokio::test]
async fn diagram_lifecycle_with_version_conflict_and_background() {
    let Some((base, site)) = setup("life").await else { return };
    let http = reqwest::Client::new();
    let url = format!("{base}/api/diagrams");
    let create = json!({"site_code": site, "name": " Planta baja ", "definition": definition()});

    let res = http.post(&url).json(&create).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let created: Value = res.json().await.unwrap();
    assert_eq!(created["name"], "Planta baja");
    // El central no interpreta los elementos: vuelve lo mismo que entro.
    assert_eq!(created["definition"], definition());
    let one = format!("{url}/{}", created["id"]);

    // Nombre repetido en el mismo sitio, y sitio inexistente.
    let res = http.post(&url).json(&create).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);
    let ghost = json!({"site_code": "no-existe", "name": "x", "definition": definition()});
    let res = http.post(&url).json(&ghost).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // Guardar con la version vigente funciona; repetirlo con la vieja es un conflicto.
    let update = json!({"name": "PB", "definition": definition(), "version": 1});
    let res = http.put(&one).json(&update).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.json::<Value>().await.unwrap()["version"], 2);
    let res = http.put(&one).json(&update).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);

    // Fondo: mayor que el limite por defecto de axum (2 MB), tipo invalido rechazado.
    let image = vec![7u8; 3 * 1024 * 1024];
    let bg = format!("{one}/background");
    let put = |v: i64, mime: &'static str| {
        http.put(format!("{bg}?version={v}")).header("content-type", mime).body(image.clone())
    };
    assert_eq!(
        put(2, "text/html").send().await.unwrap().status(),
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    let res = put(2, "image/png").send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.json::<Value>().await.unwrap()["has_background"], true);
    assert_eq!(put(2, "image/png").send().await.unwrap().status(), StatusCode::CONFLICT);

    let res = http.get(&bg).send().await.unwrap();
    assert_eq!(res.headers()["content-type"], "image/png");
    assert!(res.headers()["content-security-policy"].to_str().unwrap().contains("sandbox"));
    assert_eq!(res.bytes().await.unwrap().len(), image.len());

    let list: Value =
        http.get(format!("{url}?site={site}")).send().await.unwrap().json().await.unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["version"], 3);

    let res = http.delete(format!("{bg}?version=3")).send().await.unwrap();
    assert_eq!(res.json::<Value>().await.unwrap()["has_background"], false);
    assert_eq!(http.get(&bg).send().await.unwrap().status(), StatusCode::NOT_FOUND);

    assert_eq!(http.delete(&one).send().await.unwrap().status(), StatusCode::NO_CONTENT);
    assert_eq!(http.get(&one).send().await.unwrap().status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn limits_belong_to_one_device_even_if_tag_code_repeats() {
    let Some((base, site)) = setup("lim").await else { return };
    let http = reqwest::Client::new();
    let url = format!("{base}/api/tag-limits");
    let body = |device: &str, low: Option<f64>, high: Option<f64>| {
        json!({"site_code": site, "edge_code": "e1", "device_code": device, "tag_code": "temp_c",
               "alarm_low": low, "warn_low": null, "warn_high": null, "alarm_high": high})
    };
    let put = |b: Value| http.put(&url).json(&b).send();

    assert_eq!(put(body("d1", Some(15.0), Some(30.0))).await.unwrap().status(), StatusCode::OK);
    assert_eq!(put(body("d1", None, Some(28.0))).await.unwrap().status(), StatusCode::OK);
    assert_eq!(
        put(body("d1", Some(30.0), Some(15.0))).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(put(body("nope", None, Some(1.0))).await.unwrap().status(), StatusCode::NOT_FOUND);

    let list: Value =
        http.get(format!("{url}?site={site}")).send().await.unwrap().json().await.unwrap();
    assert_eq!(list, json!([body("d1", None, Some(28.0))]));

    let tags: Value = http
        .get(format!("{base}/api/tags/current?site={site}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(tags.as_array().unwrap().len(), 2);
    assert_eq!(tags[0]["unit"], "°C");
}
