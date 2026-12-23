mod common;

use central_server::config::{build_payload, payload_hash, PayloadMode};
use central_server::messages::HealthRuntimeMessage;
use central_server::persistence::postgres::PostgresCentralPersistence;
use central_server::persistence::CentralPersistence;
use chrono::{DateTime, Utc};
use common::{
    connect_pg, nonce, run_migrations, seed_edge, seed_scale_edge, spawn_api, spawn_api_waiting,
    test_dsn, ENROLL_TOKEN,
};
use reqwest::Method;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tokio_postgres::Client;

const KEY: &str = "clave-de-prueba";

struct Api {
    base: String,
    http: reqwest::Client,
}

impl Api {
    async fn write(&self, method: Method, path: &str, body: Value) -> (u16, Value) {
        let resp = self
            .http
            .request(method, format!("{}/api/config/edges/{path}", self.base))
            .header("x-config-key", KEY)
            .header("x-config-operator", "Ana")
            .json(&body)
            .send()
            .await
            .expect("response");
        read(resp).await
    }

    async fn ok(&self, method: Method, path: &str, body: Value) -> Value {
        let (status, body) = self.write(method, path, body).await;
        assert!((200..300).contains(&status), "{status} {body}");
        body
    }

    async fn publish(&self, edge: &str, body: Value) -> (u16, Value) {
        self.write(Method::POST, &format!("{edge}/publish"), body).await
    }

    /// Publica el borrador tal como esta ahora.
    async fn publish_now(&self, edge: &str) -> Value {
        let path = format!("{edge}/publish");
        self.ok(Method::POST, &path, self.reviewed(edge, true).await).await
    }

    /// El cuerpo para publicar lo que muestra la revision en este momento.
    async fn reviewed(&self, edge: &str, confirm: bool) -> Value {
        let review = self.review(edge).await;
        json!({"draft_hash": review["draft_hash"], "base_version": review["base_version"],
               "confirm_drivers": confirm})
    }

    /// Con el borrador que muestra la vista previa en este momento.
    async fn rollback(&self, edge: &str, version: i32, expected: i32) -> (u16, Value) {
        let url = format!("{}/api/config/edges/{edge}/versions/{version}/rollback-preview", self.base);
        let preview = read(self.http.get(url).send().await.expect("response")).await.1;
        self.rollback_seen(edge, version, expected, &preview["draft_hash"]).await
    }

    async fn rollback_seen(&self, edge: &str, version: i32, expected: i32, seen: &Value) -> (u16, Value) {
        self.write(
            Method::POST,
            &format!("{edge}/rollback"),
            json!({"version": version, "expected_version": expected, "draft_hash": seen,
                   "comment": null}),
        )
        .await
    }

    async fn preview(&self, edge: &str, version: i32) -> Value {
        self.get(&format!("config/edges/{edge}/versions/{version}/rollback-preview")).await
    }

    async fn changes(&self, edge: &str, version: i32) -> Value {
        self.get(&format!("config/edges/{edge}/versions/{version}/changes")).await
    }

    async fn rename_device(&self, edge: &str, device: &str, name: &str) {
        let tree = self.get(&format!("config/edges/{edge}")).await;
        let revision = &tree["connections"][0]["devices"][0]["revision"];
        let path = format!("{edge}/devices/{device}");
        self.ok(Method::PATCH, &path, json!({"revision": revision, "name": name})).await;
    }

    async fn get(&self, path: &str) -> Value {
        let url = format!("{}/api/{path}", self.base);
        let (status, body) = read(self.http.get(url).send().await.expect("response")).await;
        assert_eq!(status, 200, "{body}");
        body
    }

    async fn review(&self, edge: &str) -> Value {
        self.get(&format!("config/edges/{edge}/review")).await
    }

    async fn summary(&self, edge: &str) -> Value {
        let list = self.get("config/edges").await;
        let list = list.as_array().expect("list");
        let found = list.iter().find(|e| e["edge_code"] == edge).expect("edge in list");
        found.clone()
    }

    async fn runtime(&self, edge: &str) -> Value {
        self.get(&format!("edge/config/runtime?edge_id={edge}")).await
    }

    async fn rename_tag(&self, edge: &str, tag: &str, name: &str) {
        let tree = self.get(&format!("config/edges/{edge}")).await;
        let revision = &tree["connections"][0]["devices"][0]["tags"][0]["revision"];
        let path = format!("{edge}/tags/{tag}");
        self.ok(Method::PATCH, &path, json!({"revision": revision, "name": name}))
            .await;
    }

    async fn add_connection(&self, edge: &str, driver: &str) -> String {
        let code = format!("con-{}", nonce());
        let body = json!({"code": code, "name": code, "driver_type": driver,
                          "metadata_json": {"transport": {"host": "10.0.0.9"}}});
        self.ok(Method::POST, &format!("{edge}/connections"), body).await;
        code
    }

    async fn supervisor(&self, call: &str, mut body: Value) -> Value {
        body["enrollment_token"] = json!(ENROLL_TOKEN);
        let url = format!("{}/api/edge/control/{call}", self.base);
        let (status, body) = read(self.http.post(url).json(&body).send().await.expect("supervisor")).await;
        assert_eq!(status, 200, "{body}");
        body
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
fn assert_error(got: &(u16, Value), status: u16, code: &str) {
    assert_eq!((got.0, got.1["code"].as_str()), (status, Some(code)), "{}", got.1);
    assert!(!got.1["message"].as_str().expect("message").is_empty());
}

async fn setup() -> Option<(Client, Api)> {
    let dsn = test_dsn()?;
    let db = connect_pg(&dsn).await;
    run_migrations(&db).await;
    let api = Api {
        base: spawn_api(Some(KEY)).await,
        http: reqwest::Client::new(),
    };
    Some((db, api))
}

/// El latido entra por el mismo camino que en produccion.
async fn heartbeat(site: &str, edge: &str, hash: Option<&str>, drivers: Option<&[&str]>) {
    heartbeat_at(Utc::now(), site, edge, hash, drivers).await;
}

async fn heartbeat_at(
    timestamp: DateTime<Utc>,
    site: &str,
    edge: &str,
    hash: Option<&str>,
    drivers: Option<&[&str]>,
) {
    let message = HealthRuntimeMessage {
        schema_version: 1,
        source: edge.to_string(),
        status: "ok".to_string(),
        outbox_depth: 0,
        outbox_oldest_age_secs: None,
        config_hash: hash.map(str::to_string),
        config_sync_state: None,
        config_target_hash: None,
        config_last_check_at: None,
        agent_version: Some("0.1.0+abc1234".to_string()),
        supported_drivers: drivers.map(|d| d.iter().map(|d| d.to_string()).collect()),
        timestamp,
    };
    PostgresCentralPersistence::connect(&test_dsn().unwrap())
        .await
        .expect("persistence")
        .insert_health(site, edge, &message)
        .await
        .expect("health");
}

/// (version, kind, source_version, payload, hash, author, comment, orden) de la mas vieja a la mas nueva.
type Version = (i32, String, Option<i32>, String, String, String, Option<String>, Option<String>);

async fn versions(db: &Client, edge: &str) -> Vec<Version> {
    db.query(
        "SELECT v.version, v.kind, v.source_version, v.payload_json, v.config_hash, v.author,
                v.comment, v.restart_request_id
         FROM edge_config_versions v JOIN edges e ON e.id = v.edge_id
         WHERE e.edge_code = $1 ORDER BY v.version",
        &[&edge],
    )
    .await
    .expect("versions")
    .iter()
    .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3), r.get(4), r.get(5), r.get(6), r.get(7)))
    .collect()
}

/// (request_id, kind, operator, entregada, cerrada)
async fn orders(db: &Client, edge: &str) -> Vec<(String, String, Option<String>, bool, bool)> {
    db.query(
        "SELECT request_id, kind, operator, delivered_at IS NOT NULL, completed_at IS NOT NULL
         FROM edge_control_command WHERE edge_code = $1 ORDER BY id",
        &[&edge],
    )
    .await
    .expect("orders")
    .iter()
    .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3), r.get(4)))
    .collect()
}

async fn audit_actions(db: &Client, edge: &str) -> Vec<String> {
    db.query(
        "SELECT a.action FROM config_audit_events a JOIN edges e ON e.id = a.edge_id
         WHERE e.edge_code = $1 ORDER BY a.id",
        &[&edge],
    )
    .await
    .expect("audit")
    .iter()
    .map(|r| r.get(0))
    .collect()
}

async fn disable_tag(db: &Client, tag: &str) {
    db.execute(
        "UPDATE tags SET metadata_json = metadata_json || '{\"enabled\":false}' WHERE tag_code = $1",
        &[&tag],
    )
    .await
    .expect("disable");
}

#[tokio::test]
async fn publicar_ok() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    // Un edge que nunca se edito: lo que recibe hoy queda como version 1.
    let legacy = build_payload(&db, &s.edge, PayloadMode::Legacy).await.unwrap().unwrap();
    api.rename_tag(&s.edge, &s.tag, "Peso neto").await;
    let draft = build_payload(&db, &s.edge, PayloadMode::Draft).await.unwrap().unwrap();
    let hash = payload_hash(&draft);

    let (status, body) = api
        .publish(
            &s.edge,
            json!({"draft_hash": hash, "base_version": 1, "comment": " Nombre nuevo ",
                   "confirm_drivers": false}),
        )
        .await;

    assert_eq!((status, body), (200, json!({"version": 2, "config_hash": hash})));
    let request_id = format!("cfg-{}-v2", s.edge);
    let stored = versions(&db, &s.edge).await;
    assert_eq!(stored.len(), 2);
    assert_eq!((stored[0].1.as_str(), &stored[0].3), ("baseline", &legacy));
    assert_eq!(
        stored[1],
        (
            2,
            "publish".into(),
            None,
            draft.clone(),
            hash.clone(),
            "Ana".into(),
            Some("Nombre nuevo".into()),
            Some(request_id.clone())
        )
    );
    assert_eq!(
        orders(&db, &s.edge).await,
        [(request_id.clone(), "restart".into(), Some("Ana".into()), false, false)]
    );
    assert_eq!(audit_actions(&db, &s.edge).await, ["update", "publish"]);
    let runtime = api.runtime(&s.edge).await;
    assert_eq!(runtime["payload_json"], json!(draft));
    assert_eq!(runtime["config_hash"], json!(hash));

    // El supervisor la recoge por el camino de siempre.
    let pending = api.supervisor("pending", json!({"edge_id": s.edge})).await;
    assert_eq!(pending, json!({"kind": "restart", "request_id": request_id}));
}

#[tokio::test]
async fn publicar_un_edge_nunca_editado_guarda_antes_la_version_base() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    // Hoy recibe tambien lo desactivado; publicar deja de enviarlo.
    disable_tag(&db, &s.tag).await;
    let legacy = build_payload(&db, &s.edge, PayloadMode::Legacy).await.unwrap().unwrap();
    assert_eq!(api.publish_now(&s.edge).await["version"], 2);
    let stored = versions(&db, &s.edge).await;
    assert_eq!((stored[0].1.as_str(), &stored[0].3), ("baseline", &legacy));

    let (status, body) = api.rollback(&s.edge, 1, 2).await;
    assert_eq!((status, &body["version"]), (200, &json!(3)), "{body}");
    assert_eq!(api.runtime(&s.edge).await["payload_json"], json!(legacy));
}

#[tokio::test]
async fn publicar_con_errores() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    api.rename_tag(&s.edge, &s.tag, "Peso").await;
    db.execute("UPDATE tags SET source = 'nada' WHERE tag_code = $1", &[&s.tag])
        .await
        .expect("source");
    let review = api.review(&s.edge).await;
    assert_eq!(review["issues"].as_array().unwrap().len(), 1, "{review}");

    let got = api
        .publish(&s.edge, api.reviewed(&s.edge, true).await)
        .await;
    assert_error(&got, 422, "invalid_draft");
    assert_eq!(got.1["issues"], review["issues"]);
    assert_eq!(versions(&db, &s.edge).await.len(), 1);
    assert_eq!(orders(&db, &s.edge).await, []);
    assert_eq!(audit_actions(&db, &s.edge).await, ["update"]);
}

#[tokio::test]
async fn borrador_cambio() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    api.rename_tag(&s.edge, &s.tag, "Uno").await;
    let seen = api.reviewed(&s.edge, true).await;
    api.rename_tag(&s.edge, &s.tag, "Dos").await;

    let got = api.publish(&s.edge, seen).await;
    assert_error(&got, 409, "draft_changed");
    assert_eq!(versions(&db, &s.edge).await.len(), 1);
    assert_eq!(orders(&db, &s.edge).await, []);
}

/// Volver atras no toca el borrador: solo la version revisada delata que hubo otra publicacion.
#[tokio::test]
async fn publicar_no_deshace_una_vuelta_atras_que_no_se_reviso() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    for name in ["Uno", "Dos"] {
        api.rename_tag(&s.edge, &s.tag, name).await;
        api.publish_now(&s.edge).await;
    }
    api.rename_tag(&s.edge, &s.tag, "Tres").await;
    let seen = api.reviewed(&s.edge, true).await;
    assert_eq!(seen["base_version"], 3);
    assert_eq!(api.rollback(&s.edge, 2, 3).await.0, 200);
    // Otra persona repite la edicion: el borrador es el mismo, pero ya se compara con otra version.
    api.rename_tag(&s.edge, &s.tag, "Tres").await;
    let before = (
        versions(&db, &s.edge).await,
        orders(&db, &s.edge).await,
        audit_actions(&db, &s.edge).await,
    );

    assert_error(&api.publish(&s.edge, seen.clone()).await, 409, "version_changed");

    let after = (
        versions(&db, &s.edge).await,
        orders(&db, &s.edge).await,
        audit_actions(&db, &s.edge).await,
    );
    assert_eq!(after, before, "un rechazo no escribe nada");
    let again = api.reviewed(&s.edge, true).await;
    assert_eq!(again["draft_hash"], seen["draft_hash"], "el hash no lo delata");
    let (status, body) = api.publish(&s.edge, again).await;
    assert_eq!((status, &body["version"]), (200, &json!(5)), "{body}");
}

#[tokio::test]
async fn version_revisada_en_un_edge_sin_versiones() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    disable_tag(&db, &s.tag).await;
    let seen = api.reviewed(&s.edge, true).await;
    assert_eq!(seen["base_version"], Value::Null);
    // La version 1 no existia al revisar.
    let mut invented = seen.clone();
    invented["base_version"] = json!(1);
    assert_error(&api.publish(&s.edge, invented).await, 409, "version_changed");
    let mut missing = seen.clone();
    missing.as_object_mut().unwrap().remove("base_version");
    assert_error(&api.publish(&s.edge, missing).await, 422, "invalid_request");
    assert_eq!(versions(&db, &s.edge).await.len(), 0);

    let (status, body) = api.publish(&s.edge, seen).await;
    assert_eq!((status, &body["version"]), (200, &json!(2)), "{body}");
}

#[tokio::test]
async fn otra_persona_administro_el_edge_despues_de_la_revision() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    disable_tag(&db, &s.tag).await;
    let seen = api.reviewed(&s.edge, true).await;
    // Cambia el nombre del edge, que no viaja en la configuracion: el hash queda igual.
    let revision = api.summary(&s.edge).await["revision"].clone();
    api.ok(Method::PATCH, &s.edge, json!({"revision": revision, "name": "Balanzas"})).await;
    assert_eq!(api.review(&s.edge).await["draft_hash"], seen["draft_hash"]);

    assert_error(&api.publish(&s.edge, seen).await, 409, "version_changed");
    assert_eq!(versions(&db, &s.edge).await.len(), 1);
    assert_eq!(orders(&db, &s.edge).await, []);
}

/// Con el reloj del agente adelantado, un latido taparia a todos los siguientes.
#[tokio::test]
async fn un_latido_con_fecha_futura_no_congela_lo_informado() {
    let Some((db, api)) = setup().await else { return };
    let (site, edge) = seed_edge(&db).await;
    api.add_connection(&edge, "S7").await;
    let tomorrow = Utc::now() + chrono::Duration::days(1);
    heartbeat_at(tomorrow, &site, &edge, Some("viejo"), Some(&["ModbusTCP"])).await;
    let stored_in_future: bool = db
        .query_one(
            "SELECT bool_or(h.ts > now()) FROM edge_health_events h
             JOIN edges e ON e.id = h.edge_id WHERE e.edge_code = $1",
            &[&edge],
        )
        .await
        .expect("stored")
        .get(0);
    assert!(!stored_in_future);
    assert_eq!(api.summary(&edge).await["reported_hash"], "viejo");

    // Uno guardado por un central anterior conserva su fecha futura.
    db.execute(
        "INSERT INTO edge_health_events (edge_id, status, payload_json, ts)
         SELECT id, 'ok', '{\"config_hash\":\"futuro\",\"supported_drivers\":[]}', now() + interval '1 day'
         FROM edges WHERE edge_code = $1",
        &[&edge],
    )
    .await
    .expect("future heartbeat");
    heartbeat(&site, &edge, Some("nuevo"), Some(&["S7"])).await;

    assert_eq!(api.summary(&edge).await["reported_hash"], "nuevo");
    let (status, body) = api.publish(&edge, api.reviewed(&edge, false).await).await;
    assert_eq!(status, 200, "{body}");
}

#[tokio::test]
async fn sin_cambios() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let body = api.reviewed(&s.edge, true).await;
    assert_error(&api.publish(&s.edge, body).await, 409, "nothing_to_publish");
    assert_eq!(versions(&db, &s.edge).await.len(), 0, "un rechazo no deja version base");

    // Tras publicar, el mismo borrador ya no tiene nada nuevo.
    api.rename_tag(&s.edge, &s.tag, "Peso").await;
    api.publish_now(&s.edge).await;
    let got = api.publish(&s.edge, api.reviewed(&s.edge, true).await).await;
    assert_error(&got, 409, "nothing_to_publish");
    assert_eq!(orders(&db, &s.edge).await.len(), 1);
}

#[tokio::test]
async fn bytes_distintos_sin_cambios_visibles_se_pueden_publicar() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    api.rename_tag(&s.edge, &s.tag, "Peso").await;
    api.publish_now(&s.edge).await;
    // Escribir el valor por defecto no cambia lo que hace el agente, pero si los bytes.
    db.execute(
        "UPDATE tags SET metadata_json = metadata_json || '{\"interval_ms\":1000}' WHERE tag_code = $1",
        &[&s.tag],
    )
    .await
    .expect("interval");
    assert_eq!(api.review(&s.edge).await["changes"], json!([]));
    assert_eq!(api.summary(&s.edge).await["pending_changes"], 0);
    assert_eq!(api.publish_now(&s.edge).await["version"], 3);
}

#[tokio::test]
async fn driver_faltante() {
    let Some((db, api)) = setup().await else { return };
    let (site, edge) = seed_edge(&db).await;
    let code = api.add_connection(&edge, "S7").await;
    // El registro del agente distingue mayusculas: "s7" no alcanza.
    heartbeat(&site, &edge, None, Some(&["ModbusTCP", "s7"])).await;
    for confirm in [false, true] {
        let got = api.publish(&edge, api.reviewed(&edge, confirm).await).await;
        assert_error(&got, 422, "unsupported_driver");
        assert_eq!(got.1["drivers"], json!(["S7"]), "{code}");
    }
    assert_eq!(versions(&db, &edge).await.len(), 1);

    heartbeat(&site, &edge, None, Some(&["S7"])).await;
    let (status, body) = api
        .publish(&edge, api.reviewed(&edge, false).await)
        .await;
    assert_eq!(status, 200, "{body}");
}

#[tokio::test]
async fn driver_desconocido() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    // Un agente viejo no informa la lista; sin ningun latido tampoco se sabe.
    for with_heartbeat in [false, true] {
        if with_heartbeat {
            heartbeat(&s.site, &s.edge, Some("x"), None).await;
        }
        // La balanza ya estaba publicada: no hace falta confirmarla.
        let driver = if with_heartbeat { "Simulator" } else { "S7" };
        api.add_connection(&s.edge, driver).await;
        let got = api
            .publish(&s.edge, api.reviewed(&s.edge, false).await)
            .await;
        assert_error(&got, 409, "confirm_drivers");
        assert_eq!(got.1["drivers"], json!([driver]));
        let (status, body) = api
            .publish(&s.edge, api.reviewed(&s.edge, true).await)
            .await;
        assert_eq!(status, 200, "{body}");
    }
}

#[tokio::test]
async fn dos_publicaciones() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    // El identificador de un reinicio manual es "{edge}-{ms}": aqui tambien empieza con "cfg-".
    assert!(s.edge.starts_with("cfg-"));
    let reset = api
        .http
        .post(format!("{}/api/edges/reset", api.base))
        .json(&json!({"site_code": s.site, "edge_code": s.edge}))
        .send()
        .await
        .expect("reset");
    let (_, reset) = read(reset).await;
    let manual = reset["request_id"].as_str().expect("request_id").to_string();

    for name in ["Uno", "Dos"] {
        api.rename_tag(&s.edge, &s.tag, name).await;
        api.publish_now(&s.edge).await;
    }
    let state: Vec<_> = orders(&db, &s.edge)
        .await
        .into_iter()
        .map(|(id, _, _, delivered, closed)| (id, delivered, closed))
        .collect();
    let id = |v: i32| format!("cfg-{}-v{v}", s.edge);
    assert_eq!(state, [(manual.clone(), false, false), (id(2), false, true), (id(3), false, false)]);

    // Una orden ya entregada la cierra el supervisor, no una publicacion.
    let ack = json!({"edge_id": s.edge, "request_id": manual});
    api.supervisor("ack", ack).await;
    let pending = api.supervisor("pending", json!({"edge_id": s.edge})).await;
    assert_eq!(pending["request_id"], json!(id(3)));
    api.rename_tag(&s.edge, &s.tag, "Tres").await;
    api.publish_now(&s.edge).await;
    let state = orders(&db, &s.edge).await;
    assert_eq!((state[2].3, state[2].4), (true, false), "v3 entregada, sin cerrar");
}

#[tokio::test]
async fn publicaciones_simultaneas() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    api.rename_tag(&s.edge, &s.tag, "Peso").await;
    let body = api.reviewed(&s.edge, true).await;
    let (a, b) = tokio::join!(
        api.publish(&s.edge, body.clone()),
        api.publish(&s.edge, body.clone())
    );
    let (won, lost) = if a.0 == 200 { (a, b) } else { (b, a) };
    assert_eq!((won.0, &won.1["version"]), (200, &json!(2)), "{}", won.1);
    assert_error(&lost, 409, "version_changed");
    assert_eq!(versions(&db, &s.edge).await.len(), 2);
    assert_eq!(orders(&db, &s.edge).await.len(), 1);
}

#[tokio::test]
async fn si_falla_la_orden_no_queda_la_version() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    api.rename_tag(&s.edge, &s.tag, "Peso").await;
    let body = api.reviewed(&s.edge, true).await;
    let trigger = format!("falla_{}", nonce());
    db.batch_execute(&format!(
        "CREATE FUNCTION {trigger}() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'falla de prueba'; END $$;
         CREATE TRIGGER {trigger} BEFORE INSERT ON edge_control_command
           FOR EACH ROW WHEN (NEW.edge_code = '{}') EXECUTE FUNCTION {trigger}();",
        s.edge
    ))
    .await
    .expect("trigger");
    let got = api.publish(&s.edge, body.clone()).await;
    db.batch_execute(&format!(
        "DROP TRIGGER {trigger} ON edge_control_command; DROP FUNCTION {trigger}();"
    ))
    .await
    .expect("drop trigger");

    assert_error(&got, 500, "internal");
    assert_eq!(versions(&db, &s.edge).await.len(), 1);
    assert_eq!(audit_actions(&db, &s.edge).await, ["update"]);
    let (status, body) = api.publish(&s.edge, body).await;
    assert_eq!((status, &body["version"]), (200, &json!(2)), "{body}");
}

/// Si el aviso saliera antes del commit, el supervisor releeria la tabla sin la orden.
#[tokio::test]
async fn publicar_despierta_al_supervisor() {
    let Some((db, _)) = setup().await else { return };
    let api = Api {
        base: spawn_api_waiting(Some(KEY), Duration::from_secs(20)).await,
        http: reqwest::Client::new(),
    };
    let s = seed_scale_edge(&db).await;
    api.rename_tag(&s.edge, &s.tag, "Peso").await;
    let started = Instant::now();
    let publish = async {
        tokio::time::sleep(Duration::from_millis(700)).await;
        api.publish_now(&s.edge).await;
        let (status, body) = api.rollback(&s.edge, 1, 2).await;
        assert_eq!(status, 200, "{body}");
    };
    let (pending, ()) = tokio::join!(
        api.supervisor("pending", json!({"edge_id": s.edge})),
        publish
    );
    assert_eq!(pending["request_id"], json!(format!("cfg-{}-v2", s.edge)));
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[tokio::test]
async fn volver_atras() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    api.rename_tag(&s.edge, &s.tag, "Uno").await;
    let v2 = api.publish_now(&s.edge).await;
    api.rename_tag(&s.edge, &s.tag, "Dos").await;
    api.publish_now(&s.edge).await;

    let (status, body) = api.rollback(&s.edge, 2, 3).await;

    assert_eq!((status, body), (200, json!({"version": 4, "config_hash": v2["config_hash"]})));
    let stored = versions(&db, &s.edge).await;
    let (version, kind, source, payload, ..) = &stored[3];
    assert_eq!((*version, kind.as_str(), *source), (4, "rollback", Some(2)));
    assert_eq!(payload, &stored[1].3, "los mismos bytes");
    assert_eq!(api.runtime(&s.edge).await["payload_json"], json!(payload));
    assert_eq!(audit_actions(&db, &s.edge).await.last().unwrap(), "rollback");
    let last_order = orders(&db, &s.edge).await.pop().unwrap();
    assert_eq!((last_order.0, last_order.4), (format!("cfg-{}-v4", s.edge), false));

    let review = api.review(&s.edge).await;
    assert_eq!(review["changes"], json!([]), "nada por aplicar que deshaga la vuelta");
    assert_eq!(review["draft_hash"], v2["config_hash"], "el borrador arma los mismos bytes");
    let summary = api.summary(&s.edge).await;
    assert_eq!((&summary["published_version"], &summary["pending_changes"]), (&json!(4), &json!(0)));

    let list = api.get(&format!("config/edges/{}/versions", s.edge)).await;
    let list = list.as_array().unwrap();
    let numbers: Vec<_> = list.iter().map(|v| v["version"].as_i64().unwrap()).collect();
    assert_eq!(numbers, [4, 3, 2, 1]);
    let mut newest = list[0].clone();
    assert!(newest["created_at"].take().is_string());
    assert_eq!(
        newest,
        json!({"version": 4, "kind": "rollback", "source_version": 2, "author": "Ana",
               "config_hash": v2["config_hash"], "comment": null, "created_at": null})
    );
}

fn field(path: &str, before: &str, after: &str) -> Value {
    json!({"path": path, "before": before, "after": after})
}

#[tokio::test]
async fn el_historial_muestra_los_cambios_de_cada_version() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    api.rename_tag(&s.edge, &s.tag, "Uno").await;
    api.publish_now(&s.edge).await;
    api.rename_tag(&s.edge, &s.tag, "Dos").await;
    api.rename_device(&s.edge, &s.device, "Balanza nueva").await;
    api.publish_now(&s.edge).await;

    assert_eq!(
        api.changes(&s.edge, 3).await,
        json!({"previous_version": 2,
               "changes": [{"entity": "tag", "code": s.tag, "kind": "changed",
                            "fields": [field("name", "Uno", "Dos")]}],
               "catalog_changes": [{"entity": "device", "code": s.device, "kind": "changed",
                                    "fields": [field("name", &s.device, "Balanza nueva")]}]})
    );
    assert_eq!(
        api.changes(&s.edge, 1).await,
        json!({"previous_version": null, "changes": [], "catalog_changes": []})
    );
    api.rollback(&s.edge, 2, 3).await;
    let back = api.changes(&s.edge, 4).await;
    assert_eq!(back["changes"][0]["fields"], json!([field("name", "Dos", "Uno")]));
    assert_eq!(
        back["catalog_changes"][0]["fields"],
        json!([field("name", "Balanza nueva", &s.device)])
    );

    let url = format!("{}/api/config/edges/{}/versions/9/changes", api.base, s.edge);
    let got = read(api.http.get(url).send().await.expect("response")).await;
    assert_error(&got, 404, "not_found");
}

#[tokio::test]
async fn volver_atras_avisa_lo_que_se_descarta() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    for name in ["Uno", "Dos"] {
        api.rename_tag(&s.edge, &s.tag, name).await;
        api.publish_now(&s.edge).await;
    }
    assert_eq!(api.preview(&s.edge, 2).await["discarded"], json!([]));
    api.rename_tag(&s.edge, &s.tag, "Tres").await;
    api.rename_device(&s.edge, &s.device, "Sin aplicar").await;

    let preview = api.preview(&s.edge, 2).await;

    assert_eq!((&preview["current_version"], &preview["restores_draft"]), (&json!(3), &json!(true)));
    assert_eq!(preview["changes"][0]["fields"], json!([field("name", "Dos", "Uno")]));
    let discarded = preview["discarded"].as_array().unwrap();
    assert_eq!(discarded.len(), 2);
    assert_eq!(discarded[0]["fields"], json!([field("name", "Dos", "Tres")]));
    assert_eq!(discarded[1]["fields"], json!([field("name", &s.device, "Sin aplicar")]));

    // Alguien edita entre la vista previa y la confirmacion.
    api.rename_device(&s.edge, &s.device, "Otra persona").await;
    let got = api.rollback_seen(&s.edge, 2, 3, &preview["draft_hash"]).await;
    assert_error(&got, 409, "draft_changed");
    assert_error(&api.rollback_seen(&s.edge, 2, 3, &Value::Null).await, 409, "draft_changed");
    assert_eq!(versions(&db, &s.edge).await.len(), 3);
    let tree = api.get(&format!("config/edges/{}", s.edge)).await;
    assert_eq!(tree["connections"][0]["devices"][0]["name"], "Otra persona");
}

#[tokio::test]
async fn volver_atras_restaura_todo_el_borrador_sin_borrar() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let edge = &s.edge;
    let new_tag = |code: String, name: &str, n: i64| {
        json!({"code": code, "name": name, "device_code": s.device, "value_type": "float",
               "canonical": format!("PA01.LN01.AR01.X{}.TG.PV", n % 100_000_000_000_000),
               "source": "scale:compound", "unit": "kg",
               "metadata_json": {"automations": [{"id": "a1"}]}})
    };
    let (n1, n2) = (nonce() as i64, nonce() as i64 + 7);
    let (second, later) = (format!("tag-b-{n1}"), format!("tag-c-{n2}"));
    let path = format!("{edge}/tags");
    api.ok(Method::POST, &path, new_tag(second.clone(), "Segundo", n1)).await;
    let v2 = api.publish_now(edge).await;

    // Los dos canonicos se intercambian, un tag se desactiva y se agregan un tag y una conexion.
    let canonicals = "SELECT tag_code, tag_code_canonical FROM tags WHERE tag_code = ANY($1) ORDER BY id";
    let codes = vec![s.tag.clone(), second.clone()];
    let read_canonicals = || async {
        let rows = db.query(canonicals, &[&codes]).await.expect("tags");
        rows.iter().map(|r| r.get::<_, String>(1)).collect::<Vec<_>>()
    };
    let original = read_canonicals().await;
    for (tag, canonical) in [
        (&s.tag, "PA01.LN01.AR01.TEMPORAL.TG.PV"),
        (&second, original[0].as_str()),
        (&s.tag, original[1].as_str()),
    ] {
        db.execute("UPDATE tags SET tag_code_canonical = $2 WHERE tag_code = $1", &[tag, &canonical])
            .await
            .expect("canonical");
    }
    disable_tag(&db, &second).await;
    api.ok(Method::POST, &path, new_tag(later.clone(), "Posterior", n2)).await;
    let connection = api.add_connection(edge, "S7").await;
    api.publish_now(edge).await;

    let (status, body) = api.rollback(edge, 2, 3).await;

    assert_eq!((status, &body["config_hash"]), (200, &v2["config_hash"]));
    let review = api.review(edge).await;
    assert_eq!((&review["changes"], &review["draft_hash"]), (&json!([]), &v2["config_hash"]));
    assert_eq!(read_canonicals().await, original);
    let tree = api.get(&format!("config/edges/{edge}")).await;
    let tags = tree["connections"][0]["devices"][0]["tags"].as_array().unwrap();
    let states: Vec<_> = tags.iter().map(|t| (t["code"].clone(), t["enabled"].clone())).collect();
    assert_eq!(
        states,
        [(json!(s.tag), json!(true)), (json!(second), json!(true)), (json!(later), json!(false))],
        "lo posterior queda, desactivado"
    );
    assert_eq!(tree["connections"][1]["code"], json!(connection));
    assert_eq!(tree["connections"][1]["enabled"], json!(false));

    // Y se puede volver a la que se dejo.
    let (status, _) = api.rollback(edge, 3, 4).await;
    assert_eq!(status, 200);
    assert_eq!(api.review(edge).await["changes"], json!([]));
    let tree = api.get(&format!("config/edges/{edge}")).await;
    assert_eq!(tree["connections"][1]["enabled"], json!(true));
}

#[tokio::test]
async fn volver_atras_recupera_lo_borrado() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let edge = &s.edge;
    let connection = api.add_connection(edge, "S7").await;
    let read_node = || async {
        let tree = api.get(&format!("config/edges/{edge}")).await;
        tree["connections"].as_array().unwrap().iter().find(|c| c["code"] == json!(connection)).cloned()
    };
    // Desactivada al publicar: no viaja al edge y por eso se puede borrar.
    let path = format!("{edge}/connections/{connection}");
    let revision = read_node().await.unwrap()["revision"].clone();
    api.ok(Method::PATCH, &path, json!({"revision": revision, "enabled": false})).await;
    api.rename_tag(edge, &s.tag, "Uno").await;
    api.publish_now(edge).await;
    let revision = read_node().await.unwrap()["revision"].as_str().unwrap().to_string();
    api.ok(Method::DELETE, &format!("{path}?revision={revision}"), json!({})).await;
    api.rename_tag(edge, &s.tag, "Dos").await;
    api.publish_now(edge).await;
    let removed = api.changes(edge, 3).await["catalog_changes"].clone();
    assert_eq!((&removed[0]["code"], &removed[0]["kind"]), (&json!(connection), &json!("removed")));

    assert_eq!(api.rollback(edge, 2, 3).await.0, 200);

    let node = read_node().await.expect("vuelve");
    assert_eq!((&node["enabled"], &node["metadata_json"]["transport"]["host"]), (&json!(false), &json!("10.0.0.9")));
}

#[tokio::test]
async fn una_version_sin_copia_del_catalogo_no_toca_el_borrador() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    for name in ["Uno", "Dos"] {
        api.rename_tag(&s.edge, &s.tag, name).await;
        api.publish_now(&s.edge).await;
    }
    db.execute(
        "UPDATE edge_config_versions SET catalog_json = NULL
         WHERE version = 2 AND edge_id = (SELECT id FROM edges WHERE edge_code = $1)",
        &[&s.edge],
    )
    .await
    .expect("old version");

    let preview = api.preview(&s.edge, 2).await;
    assert_eq!((&preview["restores_draft"], &preview["draft_hash"]), (&json!(false), &Value::Null));
    assert_eq!(api.changes(&s.edge, 3).await["catalog_changes"], Value::Null);
    assert_eq!(api.rollback(&s.edge, 2, 3).await.0, 200);

    let review = api.review(&s.edge).await;
    assert_eq!(review["changes"][0]["fields"], json!([field("name", "Uno", "Dos")]));
}

#[tokio::test]
async fn volver_atras_desactualizado() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    for name in ["Uno", "Dos"] {
        api.rename_tag(&s.edge, &s.tag, name).await;
        api.publish_now(&s.edge).await;
    }
    assert_error(&api.rollback(&s.edge, 1, 2).await, 409, "version_changed");
    assert_error(&api.rollback(&s.edge, 9, 3).await, 404, "not_found");
    // Tampoco se vuelve a un driver que el agente informa no tener.
    heartbeat(&s.site, &s.edge, None, Some(&["S7"])).await;
    let got = api.rollback(&s.edge, 1, 3).await;
    assert_error(&got, 422, "unsupported_driver");
    assert_eq!(got.1["drivers"], json!(["SerialAscii"]));
    assert_eq!(versions(&db, &s.edge).await.len(), 3);
    assert_eq!(orders(&db, &s.edge).await.len(), 2);
}

#[tokio::test]
async fn publicar_y_volver_atras_piden_la_clave() {
    let Some((db, api)) = setup().await else { return };
    let (_, edge) = seed_edge(&db).await;
    for action in ["publish", "rollback"] {
        let url = format!("{}/api/config/edges/{edge}/{action}", api.base);
        let resp = api.http.post(url).json(&json!({})).send().await.expect("response");
        assert_error(&read(resp).await, 401, "bad_key");
    }
}

#[tokio::test]
async fn lista_de_edges_y_estado_de_aplicacion() {
    let Some((db, api)) = setup().await else { return };
    let s = seed_scale_edge(&db).await;
    let mut summary = api.summary(&s.edge).await;
    assert!(summary["revision"].take().is_string());
    assert_eq!(
        summary,
        json!({"site_code": s.site, "edge_code": s.edge, "name": s.edge, "revision": null,
               "last_seen_at": null, "online": false, "published_version": null,
               "pending_changes": 0, "apply_state": "unmanaged", "reported_hash": null,
               "agent_version": null})
    );
    let state = || async { api.summary(&s.edge).await["apply_state"].clone() };

    api.rename_tag(&s.edge, &s.tag, "Peso").await;
    let summary = api.summary(&s.edge).await;
    assert_eq!(summary["published_version"], 1);
    assert_eq!(summary["pending_changes"], 1);
    assert_eq!(summary["apply_state"], "waiting_edge", "nunca reporto");
    let old = api.runtime(&s.edge).await["config_hash"].clone();
    heartbeat(&s.site, &s.edge, old.as_str(), None).await;
    assert_eq!(state().await, "applied", "la version base es lo que ya tenia");

    let new = api.publish_now(&s.edge).await["config_hash"].clone();
    heartbeat(&s.site, &s.edge, old.as_str(), None).await;
    assert_eq!(state().await, "applying");
    age(&db, &s.edge, "requested_at", 0, 61).await;
    assert_eq!(state().await, "waiting_restart");

    let order = api.supervisor("pending", json!({"edge_id": s.edge})).await;
    assert_eq!(state().await, "applying", "el supervisor recogio la orden");
    let ack = json!({"edge_id": s.edge, "request_id": order["request_id"]});
    api.supervisor("ack", ack).await;
    assert_eq!(state().await, "applying");
    age(&db, &s.edge, "completed_at", 181, 200).await;
    assert_eq!(state().await, "not_applied");

    heartbeat(&s.site, &s.edge, new.as_str(), None).await;
    let summary = api.summary(&s.edge).await;
    assert_eq!(summary["apply_state"], "applied");
    assert_eq!(summary["reported_hash"], new);
    assert_eq!(summary["agent_version"], "0.1.0+abc1234");
    assert_eq!((&summary["online"], &summary["pending_changes"]), (&json!(true), &json!(0)));
    let tree = api.get(&format!("config/edges/{}", s.edge)).await;
    assert_eq!(tree["edge"], summary, "el arbol usa el mismo resumen");
}

/// Envejece una fecha de la orden vigente y la publicacion.
async fn age(db: &Client, edge: &str, column: &str, order_secs: i32, version_secs: i32) {
    db.execute(
        &format!(
            "UPDATE edge_control_command SET {column} = now() - make_interval(secs => $2)
             WHERE edge_code = $1"
        ),
        &[&edge, &f64::from(order_secs)],
    )
    .await
    .expect("age order");
    db.execute(
        "UPDATE edge_config_versions v SET created_at = now() - make_interval(secs => $2)
         FROM edges e WHERE e.id = v.edge_id AND e.edge_code = $1",
        &[&edge, &f64::from(version_secs)],
    )
    .await
    .expect("age version");
}

#[tokio::test]
async fn una_version_ilegible_no_oculta_a_los_demas_edges() {
    let Some((db, api)) = setup().await else { return };
    let (good, bad) = (seed_scale_edge(&db).await, seed_scale_edge(&db).await);
    api.rename_tag(&bad.edge, &bad.tag, "Peso").await;
    db.execute(
        "UPDATE edge_config_versions SET payload_json = 'roto'
         WHERE edge_id = (SELECT id FROM edges WHERE edge_code = $1)",
        &[&bad.edge],
    )
    .await
    .expect("corrupt");
    assert_eq!(api.summary(&good.edge).await["apply_state"], "unmanaged");
    assert_eq!(api.summary(&bad.edge).await["published_version"], 1);
    let got = api
        .publish(&bad.edge, json!({"draft_hash": "x", "base_version": 1, "confirm_drivers": true}))
        .await;
    assert_error(&got, 500, "internal");
}

/// Una balanza simulada, sin puerto serie, dada de alta solo desde la API.
#[tokio::test]
async fn balanza_simulada_llega_al_agente() {
    let Some((db, api)) = setup().await else { return };
    let (_, edge) = seed_edge(&db).await;
    let n = nonce();
    let mock = json!({"enabled": true, "frames": ["12.5 g\r"], "interval_ms": 500});
    let canonical = format!("PA01.LN01.AR01.S{}.TG.PV", n % 100_000_000_000_000);
    for (path, body) in [
        ("connections", json!({"code": "SIM", "name": "Balanza", "driver_type": "SerialAscii",
                               "metadata_json": {"transport": {"mock": mock}}})),
        ("devices", json!({"code": "SIM", "name": "Balanza", "connection_code": "SIM"})),
        ("tags", json!({"code": format!("sim-{n}"), "name": "Peso", "device_code": "SIM",
                        "canonical": canonical, "value_type": "string", "source": "raw"})),
    ] {
        api.ok(Method::POST, &format!("{edge}/{path}"), body).await;
    }
    assert_eq!(api.review(&edge).await["issues"], json!([]), "no necesita puerto");
    assert_eq!(api.review(&edge).await["simulated"], json!(["SIM"]));
    let legacy = build_payload(&db, &edge, PayloadMode::Legacy).await.unwrap().unwrap();
    assert!(!legacy.contains("mock"), "un edge sin versiones recibe los bytes de siempre");

    api.publish_now(&edge).await;
    let payload = api.runtime(&edge).await["payload_json"].as_str().unwrap().to_string();
    let payload: Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(payload["connections"][0]["transport"]["mock"], mock);
}
