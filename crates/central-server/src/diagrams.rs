//! Planos interactivos y limites por sensor.
//!
//! El central guarda el plano como documento y valida solo lo estructural: que elementos existen
//! y como se dibujan es asunto de la web (`web-ui-v2/src/components/diagrams`).

use crate::api::ApiState;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_postgres::error::SqlState;
use tokio_postgres::Row;
use tracing::error;

/// Un plano exportado de CAD a PNG pesa unos pocos MB. nginx tiene el mismo tope.
pub const MAX_BACKGROUND_BYTES: usize = 15 * 1024 * 1024;
const MAX_ELEMENTS: usize = 1000;
const MAX_NAME_CHARS: usize = 120;
const BACKGROUND_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];

pub fn router() -> Router<ApiState> {
    Router::new()
        .route("/api/diagrams", get(list_diagrams).post(create_diagram))
        .route(
            "/api/diagrams/:id",
            get(get_diagram).put(update_diagram).delete(delete_diagram),
        )
        .route(
            "/api/diagrams/:id/background",
            get(get_background)
                .put(put_background)
                .delete(delete_background)
                .layer(DefaultBodyLimit::max(MAX_BACKGROUND_BYTES)),
        )
        .route("/api/tag-limits", get(list_limits).put(put_limits))
}

/// Error con cuerpo `{"message": ...}`, la forma que `ApiError.userMessage` de la web sabe leer.
struct ApiFailure(StatusCode, String);

impl IntoResponse for ApiFailure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "message": self.1 }))).into_response()
    }
}

fn invalid(msg: impl Into<String>) -> ApiFailure {
    ApiFailure(StatusCode::BAD_REQUEST, msg.into())
}

fn not_found(msg: &str) -> ApiFailure {
    ApiFailure(StatusCode::NOT_FOUND, msg.to_string())
}

fn db_error(e: tokio_postgres::Error) -> ApiFailure {
    if e.code() == Some(&SqlState::UNIQUE_VIOLATION) {
        return ApiFailure(
            StatusCode::CONFLICT,
            "Ya existe un plano con ese nombre en el sitio.".to_string(),
        );
    }
    error!("diagrams query error: {}", e);
    ApiFailure(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Error al acceder a la base de datos.".to_string(),
    )
}

#[derive(Serialize)]
struct DiagramSummaryDto {
    id: i64,
    site_code: String,
    name: String,
    version: i64,
    has_background: bool,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct DiagramDto {
    #[serde(flatten)]
    summary: DiagramSummaryDto,
    definition: Value,
}

const SUMMARY_COLS: &str =
    "d.id, s.code, d.name, d.version, d.background_mime IS NOT NULL, d.updated_at";

fn summary(r: &Row) -> DiagramSummaryDto {
    DiagramSummaryDto {
        id: r.get(0),
        site_code: r.get(1),
        name: r.get(2),
        version: r.get(3),
        has_background: r.get(4),
        updated_at: r.get(5),
    }
}

fn full(r: &Row) -> DiagramDto {
    DiagramDto { summary: summary(r), definition: r.get(6) }
}

#[derive(Deserialize)]
struct SiteQuery {
    site: Option<String>,
}

#[derive(Deserialize)]
struct CreateRequest {
    site_code: String,
    name: String,
    definition: Value,
}

#[derive(Deserialize)]
struct UpdateRequest {
    name: String,
    definition: Value,
    /// Version que el editor tenia abierta.
    version: i64,
}

#[derive(Deserialize)]
struct VersionQuery {
    version: i64,
}

fn clean_name(raw: &str) -> Result<String, ApiFailure> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Err(invalid(format!(
            "El nombre debe tener entre 1 y {MAX_NAME_CHARS} caracteres."
        )));
    }
    Ok(name.to_string())
}

fn check_definition(def: &Value) -> Result<(), ApiFailure> {
    let positive = |key: &str| def.get(key).and_then(Value::as_f64).is_some_and(|v| v > 0.0);
    if !positive("width") || !positive("height") {
        return Err(invalid("El plano necesita un ancho y un alto mayores que cero."));
    }
    let elements = def
        .get("elements")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("El plano necesita una lista de elementos."))?;
    if elements.len() > MAX_ELEMENTS {
        return Err(invalid(format!("Un plano admite hasta {MAX_ELEMENTS} elementos.")));
    }
    let mut ids = std::collections::HashSet::new();
    for el in elements {
        let text = |key: &str| el.get(key).and_then(Value::as_str).filter(|s| !s.is_empty());
        let (Some(id), Some(_)) = (text("id"), text("type")) else {
            return Err(invalid("Cada elemento necesita id y tipo."));
        };
        if !ids.insert(id) {
            return Err(invalid(format!("El elemento {id} está repetido.")));
        }
    }
    Ok(())
}

async fn list_diagrams(
    State(state): State<ApiState>,
    Query(q): Query<SiteQuery>,
) -> Result<Json<Vec<DiagramSummaryDto>>, ApiFailure> {
    let rows = state
        .client
        .query(
            &format!(
                "SELECT {SUMMARY_COLS} FROM diagrams d JOIN sites s ON s.id = d.site_id
                 WHERE ($1::text IS NULL OR s.code = $1)
                 ORDER BY s.code, d.name"
            ),
            &[&q.site],
        )
        .await
        .map_err(db_error)?;
    Ok(Json(rows.iter().map(summary).collect()))
}

async fn get_diagram(
    State(state): State<ApiState>,
    Path(id): Path<i64>,
) -> Result<Json<DiagramDto>, ApiFailure> {
    let row = state
        .client
        .query_opt(
            &format!(
                "SELECT {SUMMARY_COLS}, d.definition_json
                 FROM diagrams d JOIN sites s ON s.id = d.site_id WHERE d.id = $1"
            ),
            &[&id],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(|| not_found("El plano no existe."))?;
    Ok(Json(full(&row)))
}

async fn create_diagram(
    State(state): State<ApiState>,
    Json(req): Json<CreateRequest>,
) -> Result<(StatusCode, Json<DiagramDto>), ApiFailure> {
    let name = clean_name(&req.name)?;
    check_definition(&req.definition)?;
    let row = state
        .client
        .query_opt(
            &format!(
                "WITH d AS (
                     INSERT INTO diagrams (site_id, name, definition_json)
                     SELECT id, $2::text, $3::jsonb FROM sites WHERE code = $1
                     RETURNING *
                 )
                 SELECT {SUMMARY_COLS}, d.definition_json FROM d JOIN sites s ON s.id = d.site_id"
            ),
            &[&req.site_code, &name, &req.definition],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(|| invalid(format!("El sitio {} no existe.", req.site_code)))?;
    Ok((StatusCode::CREATED, Json(full(&row))))
}

/// Por que un UPDATE condicionado a la version no toco ninguna fila.
async fn explain_miss(state: &ApiState, id: i64) -> ApiFailure {
    match state.client.query_opt("SELECT 1 FROM diagrams WHERE id = $1", &[&id]).await {
        Ok(Some(_)) => ApiFailure(
            StatusCode::CONFLICT,
            "Otra persona modificó este plano mientras lo editaba. Recargue para ver los cambios."
                .to_string(),
        ),
        Ok(None) => not_found("El plano no existe."),
        Err(e) => db_error(e),
    }
}

async fn update_diagram(
    State(state): State<ApiState>,
    Path(id): Path<i64>,
    Json(req): Json<UpdateRequest>,
) -> Result<Json<DiagramDto>, ApiFailure> {
    let name = clean_name(&req.name)?;
    check_definition(&req.definition)?;
    let row = state
        .client
        .query_opt(
            &format!(
                "WITH d AS (
                     UPDATE diagrams
                     SET name = $3, definition_json = $4, version = version + 1, updated_at = NOW()
                     WHERE id = $1 AND version = $2
                     RETURNING *
                 )
                 SELECT {SUMMARY_COLS}, d.definition_json FROM d JOIN sites s ON s.id = d.site_id"
            ),
            &[&id, &req.version, &name, &req.definition],
        )
        .await
        .map_err(db_error)?;
    match row {
        Some(r) => Ok(Json(full(&r))),
        None => Err(explain_miss(&state, id).await),
    }
}

async fn delete_diagram(
    State(state): State<ApiState>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiFailure> {
    let n = state
        .client
        .execute("DELETE FROM diagrams WHERE id = $1", &[&id])
        .await
        .map_err(db_error)?;
    if n == 0 {
        return Err(not_found("El plano no existe."));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn get_background(
    State(state): State<ApiState>,
    Path(id): Path<i64>,
) -> Result<Response, ApiFailure> {
    let row = state
        .client
        .query_opt(
            "SELECT background_mime, background_data FROM diagrams
             WHERE id = $1 AND background_data IS NOT NULL",
            &[&id],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(|| not_found("El plano no tiene imagen de fondo."))?;
    let mime: String = row.get(0);
    let data: Vec<u8> = row.get(1);
    Ok((
        [
            (header::CONTENT_TYPE, mime.as_str()),
            // La URL lleva ?v=<version>: el contenido de una URL no cambia nunca.
            (header::CACHE_CONTROL, "private, max-age=31536000, immutable"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            // Un SVG abierto directo en el navegador podria ejecutar scripts en este origen.
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
            ),
        ],
        data,
    )
        .into_response())
}

async fn set_background(
    state: &ApiState,
    id: i64,
    version: i64,
    mime: Option<&str>,
    data: Option<&[u8]>,
) -> Result<Json<DiagramDto>, ApiFailure> {
    let row = state
        .client
        .query_opt(
            &format!(
                "WITH d AS (
                     UPDATE diagrams
                     SET background_mime = $3, background_data = $4,
                         version = version + 1, updated_at = NOW()
                     WHERE id = $1 AND version = $2
                     RETURNING *
                 )
                 SELECT {SUMMARY_COLS}, d.definition_json FROM d JOIN sites s ON s.id = d.site_id"
            ),
            &[&id, &version, &mime, &data],
        )
        .await
        .map_err(db_error)?;
    match row {
        Some(r) => Ok(Json(full(&r))),
        None => Err(explain_miss(state, id).await),
    }
}

async fn put_background(
    State(state): State<ApiState>,
    Path(id): Path<i64>,
    Query(q): Query<VersionQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<DiagramDto>, ApiFailure> {
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
        .unwrap_or_default();
    if !BACKGROUND_TYPES.contains(&mime.as_str()) {
        return Err(ApiFailure(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "La imagen debe ser PNG, JPG, WebP o SVG.".to_string(),
        ));
    }
    if body.is_empty() {
        return Err(invalid("La imagen está vacía."));
    }
    set_background(&state, id, q.version, Some(&mime), Some(&body)).await
}

async fn delete_background(
    State(state): State<ApiState>,
    Path(id): Path<i64>,
    Query(q): Query<VersionQuery>,
) -> Result<Json<DiagramDto>, ApiFailure> {
    set_background(&state, id, q.version, None, None).await
}

/// `tag_code` solo es unico dentro de su device, asi que un limite se identifica con la ruta
/// completa.
#[derive(Serialize, Deserialize)]
struct TagLimitsDto {
    site_code: String,
    edge_code: String,
    device_code: String,
    tag_code: String,
    alarm_low: Option<f64>,
    warn_low: Option<f64>,
    warn_high: Option<f64>,
    alarm_high: Option<f64>,
}

fn check_limits(l: &TagLimitsDto) -> Result<(), ApiFailure> {
    let set: Vec<f64> =
        [l.alarm_low, l.warn_low, l.warn_high, l.alarm_high].into_iter().flatten().collect();
    if set.iter().any(|v| !v.is_finite()) {
        return Err(invalid("Los límites deben ser números."));
    }
    if set.windows(2).any(|w| w[0] >= w[1]) {
        return Err(invalid(
            "Los límites deben ir de menor a mayor: alarma baja, aviso bajo, aviso alto, alarma alta.",
        ));
    }
    Ok(())
}

async fn list_limits(
    State(state): State<ApiState>,
    Query(q): Query<SiteQuery>,
) -> Result<Json<Vec<TagLimitsDto>>, ApiFailure> {
    let rows = state
        .client
        .query(
            "SELECT s.code, e.edge_code, d.device_code, t.tag_code,
                    l.alarm_low, l.warn_low, l.warn_high, l.alarm_high
             FROM tag_limits l
             JOIN tags t ON t.id = l.tag_id
             JOIN devices d ON d.id = t.device_id
             JOIN edges e ON e.id = d.edge_id
             JOIN sites s ON s.id = e.site_id
             WHERE ($1::text IS NULL OR s.code = $1)
             ORDER BY 1, 2, 3, 4",
            &[&q.site],
        )
        .await
        .map_err(db_error)?;
    Ok(Json(
        rows.iter()
            .map(|r| TagLimitsDto {
                site_code: r.get(0),
                edge_code: r.get(1),
                device_code: r.get(2),
                tag_code: r.get(3),
                alarm_low: r.get(4),
                warn_low: r.get(5),
                warn_high: r.get(6),
                alarm_high: r.get(7),
            })
            .collect(),
    ))
}

/// Guarda los cuatro limites juntos. Todos vacios deja la fila sin efecto, que es "sin limites".
async fn put_limits(
    State(state): State<ApiState>,
    Json(req): Json<TagLimitsDto>,
) -> Result<Json<TagLimitsDto>, ApiFailure> {
    check_limits(&req)?;
    let n = state
        .client
        .execute(
            "INSERT INTO tag_limits (tag_id, alarm_low, warn_low, warn_high, alarm_high)
             SELECT t.id, $5::float8, $6::float8, $7::float8, $8::float8
             FROM tags t
             JOIN devices d ON d.id = t.device_id
             JOIN edges e ON e.id = d.edge_id
             JOIN sites s ON s.id = e.site_id
             WHERE s.code = $1 AND e.edge_code = $2 AND d.device_code = $3 AND t.tag_code = $4
             ON CONFLICT (tag_id) DO UPDATE
             SET alarm_low = EXCLUDED.alarm_low, warn_low = EXCLUDED.warn_low,
                 warn_high = EXCLUDED.warn_high, alarm_high = EXCLUDED.alarm_high,
                 updated_at = NOW()",
            &[
                &req.site_code,
                &req.edge_code,
                &req.device_code,
                &req.tag_code,
                &req.alarm_low,
                &req.warn_low,
                &req.warn_high,
                &req.alarm_high,
            ],
        )
        .await
        .map_err(db_error)?;
    if n == 0 {
        return Err(not_found("El sensor no existe en el catálogo."));
    }
    Ok(Json(req))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits(v: [Option<f64>; 4]) -> TagLimitsDto {
        TagLimitsDto {
            site_code: "s".into(),
            edge_code: "e".into(),
            device_code: "d".into(),
            tag_code: "t".into(),
            alarm_low: v[0],
            warn_low: v[1],
            warn_high: v[2],
            alarm_high: v[3],
        }
    }

    #[test]
    fn limits_must_be_strictly_ordered_ignoring_gaps() {
        assert!(check_limits(&limits([Some(15.0), Some(18.0), Some(25.0), Some(30.0)])).is_ok());
        assert!(check_limits(&limits([None, None, None, Some(30.0)])).is_ok());
        assert!(check_limits(&limits([None; 4])).is_ok());
        assert!(check_limits(&limits([Some(31.0), None, None, Some(30.0)])).is_err());
        assert!(check_limits(&limits([None, None, Some(30.0), Some(30.0)])).is_err());
    }

    #[test]
    fn definition_requires_size_and_unique_elements() {
        let ok = json!({"width": 100, "height": 50, "elements": [{"id": "a", "type": "sensor"}]});
        assert!(check_definition(&ok).is_ok());
        for bad in [
            json!(null),
            json!({"width": 0, "height": 50, "elements": []}),
            json!({"width": 100, "height": 50}),
            json!({"width": 100, "height": 50, "elements": [{"id": "a"}]}),
            json!({"width": 1, "height": 1, "elements": [
                {"id": "a", "type": "x"}, {"id": "a", "type": "x"}]}),
        ] {
            assert!(check_definition(&bad).is_err(), "{bad}");
        }
    }
}
