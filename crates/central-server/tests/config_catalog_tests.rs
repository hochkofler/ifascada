mod common;

use central_server::config::{build_payload, PayloadMode};
use central_server::messages::ConnectionStateMessage;
use central_server::persistence::postgres::PostgresCentralPersistence;
use central_server::persistence::CentralPersistence;
use common::{
    connect_pg, migration_sql, nonce, run_migrations, seed_edge, seed_scale_edge, spawn_api,
    test_dsn, SeededEdge,
};
use reqwest::Method;
use serde_json::{json, Value};
use tokio_postgres::Client;

const KEY: &str = "clave-de-prueba";

struct Api {
    base: String,
    http: reqwest::Client,
}

impl Api {
    async fn spawn() -> Self {
        Self {
            base: spawn_api(Some(KEY)).await,
            http: reqwest::Client::new(),
        }
    }

    /// Escritura con la clave correcta y el operador "Ana".
    async fn write(&self, method: Method, path: &str, body: Value) -> (u16, Value) {
        self.send(method, path, Some(KEY), Some("Ana"), body).await
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        key: Option<&str>,
        operator: Option<&str>,
        body: Value,
    ) -> (u16, Value) {
        let mut req = self
            .http
            .request(method, format!("{}/api/config{path}", self.base));
        if let Some(key) = key {
            req = req.header("x-config-key", key);
        }
        if let Some(operator) = operator {
            req = req.header("x-config-operator", operator);
        }
        if !body.is_null() {
            req = req.json(&body);
        }
        read(req.send().await.expect("response")).await
    }

    async fn tree(&self, edge: &str) -> Value {
        let url = format!("{}/api/config/edges/{edge}", self.base);
        let (status, tree) = read(self.http.get(url).send().await.expect("tree")).await;
        assert_eq!(status, 200, "{tree}");
        tree
    }
}

async fn read(resp: reqwest::Response) -> (u16, Value) {
    let status = resp.status().as_u16();
    let text = resp.text().await.expect("body");
    let body = serde_json::from_str(&text)
        .unwrap_or_else(|_| panic!("status {status} without a JSON body: {text:?}"));
    (status, body)
}

#[track_caller]
fn assert_error(got: (u16, Value), status: u16, code: &str) {
    assert_eq!((got.0, got.1["code"].as_str()), (status, Some(code)), "{}", got.1);
    let message = got.1["message"].as_str().expect("message");
    assert!(!message.is_empty());
    assert!(!message.contains(KEY));
}

async fn setup() -> Option<Client> {
    let dsn = test_dsn()?;
    let db = connect_pg(&dsn).await;
    run_migrations(&db).await;
    Some(db)
}

async fn count(db: &Client, table: &str, edge: &str) -> i64 {
    db.query_one(
        &format!("SELECT count(*) FROM {table} x JOIN edges e ON e.id = x.edge_id WHERE e.edge_code = $1"),
        &[&edge],
    )
    .await
    .expect("count")
    .get(0)
}

async fn audit(db: &Client, edge: &str) -> Vec<(String, String, String, String, Value, Value)> {
    db.query(
        "SELECT a.operator, a.action, a.entity_kind, a.entity_code,
                COALESCE(a.before_json, 'null'), COALESCE(a.after_json, 'null')
         FROM config_audit_events a JOIN edges e ON e.id = a.edge_id
         WHERE e.edge_code = $1 ORDER BY a.id",
        &[&edge],
    )
    .await
    .expect("audit")
    .into_iter()
    .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3), r.get(4), r.get(5)))
    .collect()
}

async fn connection_metadata(db: &Client, code: &str) -> Value {
    db.query_one(
        "SELECT metadata_json FROM connections WHERE connection_code = $1",
        &[&code],
    )
    .await
    .expect("connection")
    .get(0)
}

fn canonical() -> String {
    format!("PA01.LN01.AR01.C{}.TG.PV", nonce() % 100_000_000_000_000)
}

fn paths(s: &SeededEdge) -> (String, String, String) {
    (
        format!("/edges/{}/connections/{}", s.edge, s.conn),
        format!("/edges/{}/devices/{}", s.edge, s.device),
        format!("/edges/{}/tags/{}", s.edge, s.tag),
    )
}

fn conn_of(tree: &Value) -> &Value {
    &tree["connections"][0]
}

fn tag_body(code: &str, device: &str) -> Value {
    json!({"code": code, "name": "Peso", "device_code": device, "canonical": canonical(),
           "value_type": "string", "source": "scale:compound", "unit": "g",
           "metadata_json": {"update_mode": "on_message"}})
}

#[tokio::test]
async fn sin_clave_configurada() {
    let Some(db) = setup().await else { return };
    let (_, edge) = seed_edge(&db).await;
    for key in [None, Some("  ")] {
        let api = Api {
            base: spawn_api(key).await,
            http: reqwest::Client::new(),
        };
        let got = api.write(Method::POST, "/session", Value::Null).await;
        assert_error(got, 503, "edit_disabled");
        api.tree(&edge).await;
    }
}

/// Todas las rutas de escritura, para que ninguna quede sin proteger.
#[tokio::test]
async fn clave_incorrecta() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let (conn, device, tag) = paths(&s);
    let edge = format!("/edges/{}", s.edge);
    let before = api.tree(&s.edge).await;

    let mut routes = vec![
        (Method::POST, "/session".to_string()),
        (Method::POST, "/edges".to_string()),
        (Method::PATCH, edge.clone()),
    ];
    for collection in ["connections", "devices", "tags"] {
        routes.push((Method::POST, format!("{edge}/{collection}")));
    }
    for path in [&conn, &device, &tag] {
        routes.push((Method::PATCH, path.clone()));
        routes.push((Method::DELETE, format!("{path}?revision=1")));
    }
    for (method, path) in routes {
        for key in [None, Some("otra")] {
            let got = api
                .send(method.clone(), &path, key, Some("Ana"), json!({"name": "x"}))
                .await;
            assert_error(got, 401, "bad_key");
        }
    }

    let revision = conn_of(&before)["revision"].clone();
    let body = json!({"revision": revision, "name": "pirata"});
    let got = api.send(Method::PATCH, &conn, Some("otra"), Some("Ana"), body).await;
    assert_error(got, 401, "bad_key");

    assert_eq!(conn_of(&api.tree(&s.edge).await), conn_of(&before));
    assert_eq!(count(&db, "edge_config_versions", &s.edge).await, 0);
    assert!(audit(&db, &s.edge).await.is_empty());

    let got = api.write(Method::POST, "/session", Value::Null).await;
    assert_eq!(got, (200, json!({"ok": true})));
}

#[tokio::test]
async fn escribir_exige_nombre_de_operador() {
    let Some(_db) = setup().await else { return };
    let api = Api::spawn().await;
    for operator in [None, Some(""), Some("%20"), Some("%FF")] {
        let got = api
            .send(Method::POST, "/session", Some(KEY), operator, Value::Null)
            .await;
        assert_error(got, 422, "operator_required");
    }
}

#[tokio::test]
async fn lectura_sin_clave() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    db.batch_execute(&format!(
        "INSERT INTO connection_current_state(connection_id,state,severity,reason,last_change_at,last_seen_at)
         SELECT id,'Failed','error','COM7: access denied','2026-01-02T03:04:05Z',now()
         FROM connections WHERE connection_code='{}';
         INSERT INTO tag_current_state(tag_id,ts,value_json,quality_json,source)
         SELECT id,'2026-01-02T03:04:05Z','12.5','{{\"status\":\"Good\",\"reason\":null}}','x'
         FROM tags WHERE tag_code='{}';
         INSERT INTO edge_current_state(edge_id,status,last_seen_at)
         SELECT id,'online',now() FROM edges WHERE edge_code='{}'",
        s.conn, s.tag, s.edge
    ))
    .await
    .expect("current state");
    let api = Api::spawn().await;

    let tree = api.tree(&s.edge).await;

    let edge = &tree["edge"];
    assert_eq!(edge["site_code"], s.site);
    assert_eq!(edge["edge_code"], s.edge);
    assert_eq!(edge["name"], s.edge);
    assert_eq!(edge["online"], true);
    assert!(edge["revision"].is_string() && edge["last_seen_at"].is_string());

    let conn = conn_of(&tree);
    assert_eq!(conn["code"], s.conn);
    assert_eq!(conn["driver_type"], "SerialAscii");
    assert_eq!(conn["editable"], true);
    assert_eq!(conn["state"], "Failed");
    assert_eq!(conn["severity"], "error");
    assert_eq!(conn["reason"], "COM7: access denied");
    assert_eq!(conn["last_change_at"], "2026-01-02T03:04:05Z");
    assert_eq!(conn["metadata_json"]["transport"]["serial"]["port"], "COM7");

    let device = &conn["devices"][0];
    let tag = &device["tags"][0];
    assert_eq!(tag["value_type"], "string");
    assert_eq!(tag["source"], "scale:compound");
    assert_eq!(tag["unit"], "g");
    assert_eq!(tag["value"], 12.5);
    assert_eq!(tag["quality"], "Good");
    assert_eq!(tag["ts"], "2026-01-02T03:04:05Z");
    assert!(tag["canonical"].as_str().unwrap().starts_with("PA01."));

    // Sin versiones se compara con lo que el edge recibe hoy: nada figura como pendiente.
    for node in [conn, device, tag] {
        assert_eq!(node["enabled"], true);
        assert_eq!(node["in_published"], true);
        assert_eq!(node["ever_published"], true);
        assert!(node["revision"].is_string());
    }
    assert_eq!(tree["orphan_devices"], json!([]));

    let (status, body) = read(
        reqwest::get(format!("{}/api/config/edges/no-existe", api.base))
            .await
            .unwrap(),
    )
    .await;
    assert_error((status, body), 404, "edge_not_found");
}

#[tokio::test]
async fn operador_con_enie() {
    let Some(db) = setup().await else { return };
    let (_, edge) = seed_edge(&db).await;
    let api = Api::spawn().await;
    let revision = api.tree(&edge).await["edge"]["revision"].clone();

    let (status, body) = api
        .send(
            Method::PATCH,
            &format!("/edges/{edge}"),
            Some(KEY),
            Some("Mu%C3%B1oz"),
            json!({"name": "Línea 1", "revision": revision}),
        )
        .await;

    assert_eq!(status, 200, "{body}");
    assert_eq!(body["code"], edge);
    let after = api.tree(&edge).await;
    assert_eq!(after["edge"]["name"], "Línea 1");
    assert_eq!(after["edge"]["revision"], body["revision"]);
    let events = audit(&db, &edge).await;
    assert_eq!(events.len(), 1);
    let (operator, action, kind, code, before_json, after_json) = &events[0];
    assert_eq!(
        (operator.as_str(), action.as_str(), kind.as_str(), code),
        ("Muñoz", "update", "edge", &edge)
    );
    assert_eq!(before_json["name"], edge);
    assert_eq!(after_json["name"], "Línea 1");
}

#[tokio::test]
async fn alta_completa_de_balanza() {
    let Some(db) = setup().await else { return };
    let (site, _) = seed_edge(&db).await;
    let api = Api::spawn().await;
    let edge = format!("cfg-new-{}", nonce());
    let (status, body) = api
        .write(
            Method::POST,
            "/edges",
            json!({"site_code": site, "edge_code": edge, "name": "Pesaje"}),
        )
        .await;
    assert_eq!((status, &body["code"]), (201, &json!(edge)));

    let root = format!("/edges/{edge}");
    let tag = format!("tag_new_{}", nonce());
    let metadata = json!({
        "transport": {"serial": {"port": "COM3", "baud_rate": 9600, "data_bits": 8, "stop_bits": 1, "parity": "N"}},
        "frame": {"mode": "line", "terminator": "\r", "max_len": 128, "read_timeout_ms": 100}
    });
    let bodies = [
        ("connections", json!({"code": "BAL-01", "name": "Balanza", "driver_type": "SerialAscii", "metadata_json": metadata})),
        ("devices", json!({"code": "BAL-01", "name": "Balanza", "connection_code": "BAL-01", "metadata_json": {}})),
        ("tags", tag_body(&tag, "BAL-01")),
    ];
    let mut revisions = Vec::new();
    for (collection, body) in &bodies {
        let (status, got) = api
            .write(Method::POST, &format!("{root}/{collection}"), body.clone())
            .await;
        assert_eq!((status, &got["code"]), (201, &body["code"]), "{got}");
        revisions.push(got["revision"].clone());
    }

    let tree = api.tree(&edge).await;
    let conn = conn_of(&tree);
    let device = &conn["devices"][0];
    let got_tag = &device["tags"][0];
    assert_eq!(conn["metadata_json"], metadata);
    assert_eq!(got_tag["code"], tag);
    assert_eq!(got_tag["canonical"], bodies[2].1["canonical"]);
    for (node, revision) in [conn, device, got_tag].into_iter().zip(&revisions) {
        assert_eq!(&node["revision"], revision);
        assert_eq!(node["enabled"], true);
        assert_eq!(node["in_published"], false);
        assert_eq!(node["ever_published"], false);
    }

    let actions: Vec<_> = audit(&db, &edge)
        .await
        .into_iter()
        .map(|(_, action, kind, _, before, _)| (action, kind, before))
        .collect();
    let expected: Vec<_> = ["edge", "connection", "device", "tag"]
        .map(|kind| ("create".to_string(), kind.to_string(), Value::Null))
        .into();
    assert_eq!(actions, expected);
}

#[tokio::test]
async fn conexion_sin_estado_aparece() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let tree = api.tree(&s.edge).await;
    let conn = conn_of(&tree).as_object().unwrap();
    assert_eq!(conn["code"], s.conn);
    // Los campos opcionales van presentes, con null.
    for field in ["state", "severity", "reason", "last_change_at"] {
        assert_eq!(conn.get(field), Some(&Value::Null), "{field}");
    }
    let tag = conn["devices"][0]["tags"][0].as_object().unwrap();
    for field in ["value", "quality", "ts"] {
        assert_eq!(tag.get(field), Some(&Value::Null), "{field}");
    }
    assert_eq!(tree["edge"].get("last_seen_at"), Some(&Value::Null));
    assert_eq!(tree["edge"]["online"], false);
}

#[tokio::test]
async fn patch_conserva_claves_ajenas() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    db.execute(
        "UPDATE connections SET metadata_json = metadata_json ||
           '{\"automations\":[{\"id\":\"a1\"}],\"timeouts\":{\"reconnect_delay_ms\":7,\"max_retries\":3}}'
         WHERE connection_code = $1",
        &[&s.conn],
    )
    .await
    .expect("metadata");
    let api = Api::spawn().await;
    let (conn, _, _) = paths(&s);
    let before = connection_metadata(&db, &s.conn).await;
    let revision = conn_of(&api.tree(&s.edge).await)["revision"].clone();

    let (status, body) = api
        .write(
            Method::PATCH,
            &conn,
            json!({"revision": revision, "metadata_patch": {"timeouts": {"request_timeout_ms": 500, "max_retries": null}}}),
        )
        .await;

    assert_eq!(status, 200, "{body}");
    let mut expected = before;
    expected["timeouts"] = json!({"reconnect_delay_ms": 7, "request_timeout_ms": 500});
    assert_eq!(connection_metadata(&db, &s.conn).await, expected);

    let (status, body) = api
        .write(
            Method::PATCH,
            &conn,
            json!({"revision": body["revision"], "metadata_json": {"solo": 1}}),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(connection_metadata(&db, &s.conn).await, json!({"solo": 1}));

    let got = api
        .write(
            Method::PATCH,
            &conn,
            json!({"revision": body["revision"], "metadata_json": {}, "metadata_patch": {}}),
        )
        .await;
    assert_error(got, 422, "invalid_request");
}

#[tokio::test]
async fn revision_vieja() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let (conn, device, tag) = paths(&s);
    let tree = api.tree(&s.edge).await;
    let c = conn_of(&tree);
    let d = &c["devices"][0];
    for (path, node) in [(&conn, c), (&device, d), (&tag, &d["tags"][0])] {
        let revision = &node["revision"];
        let (status, body) = api
            .write(Method::PATCH, path, json!({"revision": revision, "name": "primero"}))
            .await;
        assert_eq!(status, 200, "{body}");
        let got = api
            .write(Method::PATCH, path, json!({"revision": revision, "name": "segundo"}))
            .await;
        assert_error(got, 409, "stale_revision");
        let url = format!("{path}?revision={}", revision.as_str().unwrap());
        let got = api.write(Method::DELETE, &url, Value::Null).await;
        assert_error(got, 409, "stale_revision");
    }
    let edge_path = format!("/edges/{}", s.edge);
    let got = api
        .write(Method::PATCH, &edge_path, json!({"revision": "0", "name": "segundo"}))
        .await;
    assert_error(got, 409, "stale_revision");

    let after = api.tree(&s.edge).await;
    let c = conn_of(&after);
    let d = &c["devices"][0];
    for node in [c, d, &d["tags"][0]] {
        assert_eq!(node["name"], "primero");
    }
    assert_eq!(after["edge"]["name"], s.edge);
    assert_eq!(audit(&db, &s.edge).await.len(), 3);
}

/// La revision se comprueba con el edge ya bloqueado: quien espera ve el cambio del otro.
#[tokio::test]
async fn revision_se_comprueba_bajo_el_bloqueo() {
    let Some(mut db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let (conn, _, _) = paths(&s);
    let revision = conn_of(&api.tree(&s.edge).await)["revision"].clone();

    let monitor = connect_pg(&test_dsn().unwrap()).await;
    let tx = db.transaction().await.expect("begin");
    let pid: i32 = tx.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
    tx.execute("SELECT 1 FROM edges WHERE edge_code = $1 FOR UPDATE", &[&s.edge])
        .await
        .expect("lock");
    tx.execute(
        "UPDATE connections SET name = 'primero' WHERE connection_code = $1",
        &[&s.conn],
    )
    .await
    .expect("update");

    let commit_when_blocked = async {
        for _ in 0..200 {
            let waiting: bool = monitor
                .query_one(
                    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)))",
                    &[&pid],
                )
                .await
                .expect("activity")
                .get(0);
            if waiting {
                tx.commit().await.expect("commit");
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("the PATCH never waited for the edge lock");
    };
    let patch = api.write(
        Method::PATCH,
        &conn,
        json!({"revision": revision, "name": "segundo"}),
    );
    let (got, ()) = tokio::join!(patch, commit_when_blocked);

    assert_error(got, 409, "stale_revision");
    assert_eq!(conn_of(&api.tree(&s.edge).await)["name"], "primero");
}

/// Una edicion detenida por el bloqueo de otra sesion no frena la telemetria (sus claves foraneas
/// consultan el edge y el tag bloqueados) y se rinde sola.
#[tokio::test]
async fn edicion_bloqueada_responde_busy_sin_frenar_la_telemetria() {
    let Some(mut db) = setup().await else { return };
    db.batch_execute(&migration_sql("0002_timescale_historian.sql"))
        .await
        .expect("historian");
    let s = seed_scale_edge(&db).await;
    db.execute(
        "INSERT INTO devices(edge_id,connection_id,device_code,name,driver_type)
         SELECT edge_id,connection_id,'D2','D2',driver_type FROM devices WHERE device_code=$1",
        &[&s.device],
    )
    .await
    .expect("second device");
    let api = Api::spawn().await;
    let before = api.tree(&s.edge).await;
    let revision = conn_of(&before)["devices"][0]["tags"][0]["revision"].clone();

    let ingest = connect_pg(&test_dsn().unwrap()).await;
    ingest.batch_execute("SET lock_timeout = '1s'").await.expect("timeout");
    let holder = db.transaction().await.expect("begin");
    let pid: i32 = holder.query_one("SELECT pg_backend_pid()", &[]).await.unwrap().get(0);
    holder
        .execute(
            "SELECT 1 FROM devices d JOIN edges e ON e.id = d.edge_id
             WHERE e.edge_code = $1 AND d.device_code = 'D2' FOR UPDATE OF d",
            &[&s.edge],
        )
        .await
        .expect("hold D2");

    // El PATCH ya tiene el edge y el tag cuando se detiene en el equipo de destino.
    let (_, _, tag) = paths(&s);
    let patch = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        api.write(Method::PATCH, &tag, json!({"revision": revision, "device_code": "D2"})),
    );
    let insert_while_blocked = async {
        for _ in 0..200 {
            let waiting: bool = ingest
                .query_one(
                    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)))",
                    &[&pid],
                )
                .await
                .expect("activity")
                .get(0);
            if waiting {
                return ingest
                    .execute(
                        "INSERT INTO telemetry_samples(ts,site_id,edge_id,tag_id,quality_status,source)
                         SELECT now(),e.site_id,e.id,t.id,'Good','test'
                         FROM tags t JOIN devices d ON d.id=t.device_id JOIN edges e ON e.id=d.edge_id
                         WHERE t.tag_code=$1",
                        &[&s.tag],
                    )
                    .await;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("the PATCH never waited for the held row");
    };
    let (got, inserted) = tokio::join!(patch, insert_while_blocked);

    assert_eq!(inserted.expect("telemetry must not wait for an edit"), 1);
    assert_error(got.expect("the PATCH must give up on its own"), 503, "busy");
    holder.rollback().await.expect("release");
    assert_eq!(api.tree(&s.edge).await["connections"], before["connections"]);
    assert_eq!(count(&db, "edge_config_versions", &s.edge).await, 0);
    assert!(audit(&db, &s.edge).await.is_empty());
}

/// El estado que informa el edge no es un cambio de configuracion: no debe vencer la revision.
#[tokio::test]
async fn el_estado_de_la_conexion_no_cambia_la_revision() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let before = api.tree(&s.edge).await;

    PostgresCentralPersistence::connect(&test_dsn().unwrap())
        .await
        .expect("persistence")
        .insert_connection_state(
            &s.site,
            &s.edge,
            &ConnectionStateMessage {
                schema_version: 1,
                source: "edge/test".to_string(),
                connection_id: s.conn.clone(),
                state: "Failed".to_string(),
                reason: None,
                timestamp: chrono::Utc::now(),
            },
        )
        .await
        .expect("state");

    let after = api.tree(&s.edge).await;
    assert!(conn_of(&after)["state"].is_string());
    assert_eq!(conn_of(&after)["revision"], conn_of(&before)["revision"]);
}

#[tokio::test]
async fn tag_code_repetido_en_otro_edge() {
    let Some(db) = setup().await else { return };
    let a = seed_scale_edge(&db).await;
    let b = seed_scale_edge(&db).await;
    let api = Api::spawn().await;

    let path = format!("/edges/{}/tags", b.edge);
    let got = api.write(Method::POST, &path, tag_body(&a.tag, &b.device)).await;
    assert_error(got, 409, "duplicate_code");

    // Una escritura rechazada no deja rastro, tampoco la version base.
    assert_eq!(count(&db, "edge_config_versions", &b.edge).await, 0);
    assert!(audit(&db, &b.edge).await.is_empty());

    let mut body = tag_body(&format!("tag-otro-{}", nonce()), &b.device);
    body["canonical"] = conn_of(&api.tree(&a.edge).await)["devices"][0]["tags"][0]["canonical"].clone();
    let got = api.write(Method::POST, &path, body).await;
    assert_error(got, 409, "duplicate_canonical");
}

#[tokio::test]
async fn edge_code_repetido_en_otro_sitio() {
    let Some(db) = setup().await else { return };
    let (_, edge) = seed_edge(&db).await;
    let (other_site, _) = seed_edge(&db).await;
    let api = Api::spawn().await;
    let body = json!({"site_code": other_site, "edge_code": edge, "name": "x"});
    let got = api.write(Method::POST, "/edges", body).await;
    assert_error(got, 409, "duplicate_code");

    let body = json!({"site_code": "no-existe", "edge_code": format!("e-{}", nonce()), "name": "x"});
    let got = api.write(Method::POST, "/edges", body).await;
    assert_error(got, 422, "unknown_site");
}

#[tokio::test]
async fn edge_code_en_dos_sitios_es_ambiguo() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let (other_site, _) = seed_edge(&db).await;
    db.execute(
        "INSERT INTO edges(site_id,edge_code,name) SELECT id,$2,$2 FROM sites WHERE code=$1",
        &[&other_site, &s.edge],
    )
    .await
    .expect("second edge");
    let api = Api::spawn().await;
    let url = format!("{}/api/config/edges/{}", api.base, s.edge);
    let got = read(reqwest::get(url).await.unwrap()).await;
    assert_error(got, 409, "ambiguous_edge");
    let (conn, _, _) = paths(&s);
    let got = api
        .write(Method::PATCH, &conn, json!({"revision": "1", "name": "x"}))
        .await;
    assert_error(got, 409, "ambiguous_edge");
}

#[tokio::test]
async fn canonico_invalido() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let path = format!("/edges/{}/tags", s.edge);
    for canonical in [json!("planta.uno"), Value::Null] {
        let mut body = tag_body(&format!("tag-can-{}", nonce()), &s.device);
        body["canonical"] = canonical.clone();
        let got = api.write(Method::POST, &path, body).await;
        assert_error(got, 422, "invalid_canonical");

        let revision =
            conn_of(&api.tree(&s.edge).await)["devices"][0]["tags"][0]["revision"].clone();
        let body = json!({"revision": revision, "canonical": canonical});
        let got = api.write(Method::PATCH, &paths(&s).2, body).await;
        assert_error(got, 422, "invalid_canonical");
    }
}

#[tokio::test]
async fn borrar_publicado() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let (conn, device, tag) = paths(&s);
    let tree = api.tree(&s.edge).await;
    let c = conn_of(&tree);
    let d = &c["devices"][0];
    for (path, node) in [(&conn, c), (&device, d), (&tag, &d["tags"][0])] {
        let url = format!("{path}?revision={}", node["revision"].as_str().unwrap());
        let got = api.write(Method::DELETE, &url, Value::Null).await;
        assert_error(got, 409, "already_published");
    }
    let got = api.write(Method::DELETE, &tag, Value::Null).await;
    assert_error(got, 422, "invalid_request");
    // Todo sigue en su lugar y sin tocar.
    assert_eq!(api.tree(&s.edge).await, tree);
}

/// Una version ilegible no puede contar como vacia: permitiria borrar algo ya publicado.
#[tokio::test]
async fn version_ilegible_impide_borrar() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let path = format!("/edges/{}/connections", s.edge);
    let body = json!({"code": "TMP", "name": "t", "driver_type": "S7", "metadata_json": {}});
    let (status, created) = api.write(Method::POST, &path, body).await;
    assert_eq!(status, 201, "{created}");
    let url = format!("{path}/TMP?revision={}", created["revision"].as_str().unwrap());

    for (version, payload) in [(2, "esto no es json"), (3, "{}")] {
        db.execute(
            "INSERT INTO edge_config_versions(edge_id,version,kind,payload_json,config_hash,author)
             SELECT id,$2,'publish',$3,'x','Ana' FROM edges WHERE edge_code=$1",
            &[&s.edge, &version, &payload],
        )
        .await
        .expect("unreadable version");
        let got = api.write(Method::DELETE, &url, Value::Null).await;
        assert_error(got, 500, "internal");
        db.execute(
            "DELETE FROM edge_config_versions v USING edges e
             WHERE e.id = v.edge_id AND e.edge_code = $1 AND v.version = $2",
            &[&s.edge, &version],
        )
        .await
        .expect("clean up");
    }
    // La fila sobrevivio: con las versiones legibles el borrado procede.
    assert_eq!(api.write(Method::DELETE, &url, Value::Null).await.0, 200);
}

#[tokio::test]
async fn borrar_nunca_publicado() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let root = format!("/edges/{}", s.edge);
    let tag = format!("tag-tmp-{}", nonce());
    let mut urls = Vec::new();
    for (collection, body) in [
        ("connections", json!({"code": "TMP", "name": "t", "driver_type": "S7", "metadata_json": {}})),
        ("devices", json!({"code": "TMP", "name": "t", "connection_code": "TMP", "metadata_json": {}})),
        ("tags", tag_body(&tag, "TMP")),
    ] {
        let (status, got) = api
            .write(Method::POST, &format!("{root}/{collection}"), body)
            .await;
        assert_eq!(status, 201, "{got}");
        urls.push(format!(
            "{root}/{collection}/{}?revision={}",
            got["code"].as_str().unwrap(),
            got["revision"].as_str().unwrap()
        ));
    }

    // Con dependencias no se borra; de hoja a raiz, si.
    let got = api.write(Method::DELETE, &urls[0], Value::Null).await;
    assert_error(got, 409, "has_dependencies");
    for url in urls.iter().rev() {
        let got = api.write(Method::DELETE, url, Value::Null).await;
        assert_eq!(got, (200, json!({"ok": true})));
    }
    let got = api.write(Method::DELETE, &urls[0], Value::Null).await;
    assert_error(got, 404, "not_found");

    let tree = api.tree(&s.edge).await;
    assert_eq!(tree["connections"].as_array().unwrap().len(), 1);
    let last = audit(&db, &s.edge).await.pop().unwrap();
    assert_eq!((last.1.as_str(), last.2.as_str()), ("delete", "connection"));
    assert_eq!(last.4["driver_type"], "S7");
    assert_eq!(last.5, Value::Null);
}

#[tokio::test]
async fn cambiar_codigo() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let (conn, device, tag) = paths(&s);
    let revision = conn_of(&api.tree(&s.edge).await)["revision"].clone();
    for (path, field) in [
        (&conn, "code"),
        (&conn, "connection_code"),
        (&conn, "driver_type"),
        (&device, "code"),
        (&device, "device_code"),
        (&tag, "code"),
        (&tag, "tag_code"),
    ] {
        let got = api
            .write(Method::PATCH, path, json!({"revision": revision, field: "otro"}))
            .await;
        assert_error(got, 422, "invalid_request");
    }
    // Un nulo no es "sin cambios", y un nombre no puede quedar en blanco.
    for name in [Value::Null, json!("  ")] {
        let body = json!({"revision": revision, "name": name});
        assert_eq!(api.write(Method::PATCH, &conn, body).await.0, 422);
    }
    assert_eq!(conn_of(&api.tree(&s.edge).await)["revision"], revision);
}

#[tokio::test]
async fn codigos_nuevos_invalidos() {
    let Some(db) = setup().await else { return };
    let (_, edge) = seed_edge(&db).await;
    let api = Api::spawn().await;
    let path = format!("/edges/{edge}/connections");
    for code in ["", "con espacio", "a/b", "a#", "a+", ".."] {
        let body = json!({"code": code, "name": "x", "driver_type": "S7", "metadata_json": {}});
        let got = api.write(Method::POST, &path, body).await;
        assert_error(got, 422, "invalid_code");
    }
    let body = json!({"code": "ok", "name": "x", "driver_type": "Printer", "metadata_json": {}});
    let got = api.write(Method::POST, &path, body).await;
    assert_error(got, 422, "invalid_driver");
}

#[tokio::test]
async fn driver_no_soportado() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    // Otra conexion con driver no soportado, con su equipo y tag, y un equipo sin conexion.
    let n = nonce();
    let printer_tag = format!("tag-imp-{n}");
    db.batch_execute(&format!(
        "INSERT INTO connections(edge_id,connection_code,name,driver_type)
         SELECT id,'IMP','IMP','EscPosWindows' FROM edges WHERE edge_code='{edge}';
         INSERT INTO devices(edge_id,connection_id,device_code,name,driver_type)
         SELECT edge_id,id,'IMP','IMP',driver_type FROM connections
         WHERE connection_code='IMP' AND edge_id=(SELECT id FROM edges WHERE edge_code='{edge}');
         INSERT INTO devices(edge_id,device_code,name,driver_type)
         SELECT id,'SUELTO','SUELTO','S7' FROM edges WHERE edge_code='{edge}';
         INSERT INTO tags(device_id,tag_code,name,value_type,source,tag_code_canonical,display_name)
         SELECT d.id,'{printer_tag}','x','string','x','{canonical}','x'
         FROM devices d JOIN edges e ON e.id=d.edge_id
         WHERE e.edge_code='{edge}' AND d.device_code='IMP';",
        edge = s.edge,
        canonical = canonical(),
    ))
    .await
    .expect("printer");
    let api = Api::spawn().await;
    let tree = api.tree(&s.edge).await;
    let printer = &tree["connections"][1];
    let orphan = &tree["orphan_devices"][0];
    assert_eq!(printer["code"], "IMP");
    assert_eq!(printer["editable"], false);
    assert_eq!(orphan["code"], "SUELTO");

    let root = format!("/edges/{}", s.edge);
    let device = &printer["devices"][0];
    for (path, node) in [
        ("connections/IMP".to_string(), printer),
        ("devices/IMP".to_string(), device),
        (format!("tags/{printer_tag}"), &device["tags"][0]),
        ("devices/SUELTO".to_string(), orphan),
    ] {
        let revision = node["revision"].as_str().unwrap();
        let body = json!({"revision": revision, "name": "x"});
        let got = api.write(Method::PATCH, &format!("{root}/{path}"), body).await;
        assert_error(got, 409, "read_only");
        let url = format!("{root}/{path}?revision={revision}");
        let got = api.write(Method::DELETE, &url, Value::Null).await;
        assert_error(got, 409, "read_only");
    }

    // Tampoco se crea ni se mueve nada hacia alli.
    let body = json!({"code": "NUEVO", "name": "x", "connection_code": "IMP", "metadata_json": {}});
    let got = api.write(Method::POST, &format!("{root}/devices"), body).await;
    assert_error(got, 409, "read_only");
    let (_, device_path, tag_path) = paths(&s);
    let device = &conn_of(&tree)["devices"][0];
    let body = json!({"revision": device["revision"], "connection_code": "IMP"});
    let got = api.write(Method::PATCH, &device_path, body).await;
    assert_error(got, 409, "read_only");
    for target in ["IMP", "SUELTO"] {
        let body = tag_body(&format!("tag-ro-{}", nonce()), target);
        let got = api.write(Method::POST, &format!("{root}/tags"), body).await;
        assert_error(got, 409, "read_only");
        let body = json!({"revision": device["tags"][0]["revision"], "device_code": target});
        let got = api.write(Method::PATCH, &tag_path, body).await;
        assert_error(got, 409, "read_only");
    }
    assert!(audit(&db, &s.edge).await.is_empty());
}

#[tokio::test]
async fn primera_edicion_crea_base() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let expected = build_payload(&db, &s.edge, PayloadMode::Legacy)
        .await
        .expect("payload")
        .expect("connections");
    let api = Api::spawn().await;
    let (conn, _, _) = paths(&s);
    let mut revision = conn_of(&api.tree(&s.edge).await)["revision"].clone();
    for name in ["uno", "dos"] {
        let (status, body) = api
            .write(Method::PATCH, &conn, json!({"revision": revision, "name": name}))
            .await;
        assert_eq!(status, 200, "{body}");
        revision = body["revision"].clone();
    }

    let rows = db
        .query(
            "SELECT v.version, v.kind, v.author, v.payload_json FROM edge_config_versions v
             JOIN edges e ON e.id = v.edge_id WHERE e.edge_code = $1",
            &[&s.edge],
        )
        .await
        .expect("versions");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].get::<_, i32>(0), 1);
    assert_eq!(rows[0].get::<_, String>(1), "baseline");
    assert_eq!(rows[0].get::<_, String>(2), "Ana");
    assert_eq!(rows[0].get::<_, String>(3), expected);
    assert_eq!(conn_of(&api.tree(&s.edge).await)["in_published"], true);

    // Una version posterior sin nada: ya no esta en la vigente, pero si estuvo publicado.
    db.execute(
        "INSERT INTO edge_config_versions(edge_id,version,kind,payload_json,config_hash,author)
         SELECT id,2,'publish','{\"automations\":[],\"connections\":[]}','x','Ana'
         FROM edges WHERE edge_code=$1",
        &[&s.edge],
    )
    .await
    .expect("version 2");
    let tree = api.tree(&s.edge).await;
    let c = conn_of(&tree);
    for node in [c, &c["devices"][0], &c["devices"][0]["tags"][0]] {
        assert_eq!(node["in_published"], false);
        assert_eq!(node["ever_published"], true);
    }
}

#[tokio::test]
async fn desactivar_y_editar_tag() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let (conn, device, tag) = paths(&s);
    let tree = api.tree(&s.edge).await;
    let c = conn_of(&tree);
    for (path, node) in [(&conn, c), (&device, &c["devices"][0])] {
        let body = json!({"revision": node["revision"], "enabled": false});
        assert_eq!(api.write(Method::PATCH, path, body).await.0, 200);
    }
    let tree = api.tree(&s.edge).await;
    let d = &conn_of(&tree)["devices"][0];
    assert_eq!(conn_of(&tree)["enabled"], false);
    assert_eq!(d["enabled"], false);
    // No se propaga a los hijos: quien muestra el arbol decide.
    assert_eq!(d["tags"][0]["enabled"], true);

    let new_canonical = canonical();
    let (status, body) = api
        .write(
            Method::PATCH,
            &tag,
            json!({"revision": d["tags"][0]["revision"], "enabled": false, "name": "Neto",
                   "canonical": new_canonical, "value_type": "float", "source": "scale:value",
                   "unit": null}),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    // Reemplazar los metadatos completos no reactiva un tag desactivado.
    let (status, body) = api
        .write(
            Method::PATCH,
            &tag,
            json!({"revision": body["revision"], "metadata_json": {"update_mode": "on_change"}}),
        )
        .await;
    assert_eq!(status, 200, "{body}");

    let tree = api.tree(&s.edge).await;
    let t = &conn_of(&tree)["devices"][0]["tags"][0];
    assert_eq!(t["enabled"], false);
    assert_eq!(t["metadata_json"], json!({"update_mode": "on_change", "enabled": false}));
    assert_eq!(t["name"], "Neto");
    assert_eq!(t["canonical"], new_canonical);
    assert_eq!(t["value_type"], "float");
    assert_eq!(t["source"], "scale:value");
    assert_eq!(t["unit"], Value::Null);
}

#[tokio::test]
async fn mover_equipo_y_tag() {
    let Some(db) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let api = Api::spawn().await;
    let root = format!("/edges/{}", s.edge);
    for (collection, body) in [
        ("connections", json!({"code": "PLC", "name": "PLC", "driver_type": "s7", "metadata_json": {}})),
        ("devices", json!({"code": "D2", "name": "D2", "connection_code": "PLC", "metadata_json": {}})),
    ] {
        let got = api.write(Method::POST, &format!("{root}/{collection}"), body).await;
        assert_eq!(got.0, 201, "{}", got.1);
    }
    let (_, device, tag) = paths(&s);
    let tree = api.tree(&s.edge).await;
    // El agente distingue mayusculas en el nombre del driver.
    assert_eq!(tree["connections"][1]["driver_type"], "S7");
    let d = &conn_of(&tree)["devices"][0];

    let body = json!({"revision": d["revision"], "connection_code": "NO"});
    assert_error(api.write(Method::PATCH, &device, body).await, 422, "unknown_connection");
    let body = json!({"revision": d["tags"][0]["revision"], "device_code": "NO"});
    assert_error(api.write(Method::PATCH, &tag, body).await, 422, "unknown_device");

    let body = json!({"revision": d["tags"][0]["revision"], "device_code": "D2"});
    assert_eq!(api.write(Method::PATCH, &tag, body).await.0, 200);
    let body = json!({"revision": d["revision"], "connection_code": "PLC"});
    assert_eq!(api.write(Method::PATCH, &device, body).await.0, 200);

    let tree = api.tree(&s.edge).await;
    assert_eq!(conn_of(&tree)["devices"], json!([]));
    let devices = tree["connections"][1]["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 2);
    let d2 = devices.iter().find(|d| d["code"] == "D2").unwrap();
    assert_eq!(d2["tags"][0]["code"], s.tag);
    let events = audit(&db, &s.edge).await;
    let moved = &events[events.len() - 1];
    assert_eq!(moved.4["connection_code"], s.conn);
    assert_eq!(moved.5["connection_code"], "PLC");
}
