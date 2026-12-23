//! Rutas de `/api/config`. Ver es libre; todo manejador de escritura recibe un `Operator`, que
//! solo se obtiene con la clave de edicion.

use super::catalog::{
    self, connect_writer, ConnectionPatch, DevicePatch, EdgePatch, NewConnection, NewDevice,
    NewEdge, NewTag, TagPatch, Written,
};
use super::history::{RollbackPreview, VersionChanges};
use super::publish::{self, PublishRequest, Published, RollbackRequest, VersionSummary};
use super::tree::{self, EdgeSummary, EdgeTree};
use super::{ConfigError, ConfigReview, Operator};
use crate::api::ApiState;
use axum::extract::{FromRequest, Path, Query, Request, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

type Created = Result<(StatusCode, Json<Written>), ConfigError>;
type Updated = Result<Json<Written>, ConfigError>;
type Deleted = Result<Json<Value>, ConfigError>;

pub fn router() -> Router<ApiState> {
    Router::new()
        .route("/api/config/session", post(check_session))
        .route("/api/config/edges", get(list_edges).post(create_edge))
        .route("/api/config/edges/:edge", get(get_tree).patch(update_edge))
        .route("/api/config/edges/:edge/review", get(get_review))
        .route("/api/config/edges/:edge/versions", get(list_versions))
        .route(
            "/api/config/edges/:edge/versions/:version/changes",
            get(get_version_changes),
        )
        .route(
            "/api/config/edges/:edge/versions/:version/rollback-preview",
            get(get_rollback_preview),
        )
        .route("/api/config/edges/:edge/publish", post(publish_draft))
        .route("/api/config/edges/:edge/rollback", post(rollback))
        .route("/api/config/edges/:edge/connections", post(create_connection))
        .route(
            "/api/config/edges/:edge/connections/:code",
            patch(update_connection).delete(delete_connection),
        )
        .route("/api/config/edges/:edge/devices", post(create_device))
        .route(
            "/api/config/edges/:edge/devices/:code",
            patch(update_device).delete(delete_device),
        )
        .route("/api/config/edges/:edge/tags", post(create_tag))
        .route(
            "/api/config/edges/:edge/tags/:code",
            patch(update_tag).delete(delete_tag),
        )
}

/// Como `axum::Json`, pero el rechazo sale con el formato de error del modulo.
struct Body<T>(T);

#[axum::async_trait]
impl<T: DeserializeOwned> FromRequest<ApiState> for Body<T> {
    type Rejection = ConfigError;

    async fn from_request(req: Request, state: &ApiState) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(req, state).await {
            Ok(Json(body)) => Ok(Self(body)),
            Err(e) => Err(ConfigError::new(
                e.status(),
                "invalid_request",
                "Los datos enviados no son válidos: falta un campo, sobra uno que no se puede editar o alguno tiene un tipo incorrecto.",
            )),
        }
    }
}

#[derive(Deserialize)]
struct DeleteQuery {
    revision: String,
}

fn required_revision(query: Option<Query<DeleteQuery>>) -> Result<String, ConfigError> {
    query.map(|Query(q)| q.revision).ok_or_else(|| {
        ConfigError::unprocessable(
            "invalid_request",
            "Falta indicar la revisión del elemento a borrar.",
        )
    })
}

async fn check_session(_: Operator) -> Json<Value> {
    Json(json!({"ok": true}))
}

async fn list_edges(
    State(state): State<ApiState>,
) -> Result<Json<Vec<EdgeSummary>>, ConfigError> {
    let mut client = connect_writer(&state).await?;
    Ok(Json(tree::read_edges(&mut client).await?))
}

async fn get_tree(
    State(state): State<ApiState>,
    Path(edge): Path<String>,
) -> Result<Json<EdgeTree>, ConfigError> {
    let mut client = connect_writer(&state).await?;
    Ok(Json(tree::read_tree(&mut client, &edge).await?))
}

async fn get_review(
    State(state): State<ApiState>,
    Path(edge): Path<String>,
) -> Result<Json<ConfigReview>, ConfigError> {
    let mut client = connect_writer(&state).await?;
    Ok(Json(tree::read_review(&mut client, &edge).await?))
}

async fn list_versions(
    State(state): State<ApiState>,
    Path(edge): Path<String>,
) -> Result<Json<Vec<VersionSummary>>, ConfigError> {
    Ok(Json(publish::list_versions(&state.client, &edge).await?))
}

async fn get_version_changes(
    State(state): State<ApiState>,
    Path((edge, version)): Path<(String, i32)>,
) -> Result<Json<VersionChanges>, ConfigError> {
    let mut client = connect_writer(&state).await?;
    Ok(Json(tree::read_version_changes(&mut client, &edge, version).await?))
}

async fn get_rollback_preview(
    State(state): State<ApiState>,
    Path((edge, version)): Path<(String, i32)>,
) -> Result<Json<RollbackPreview>, ConfigError> {
    let mut client = connect_writer(&state).await?;
    Ok(Json(tree::read_rollback_preview(&mut client, &edge, version).await?))
}

async fn publish_draft(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path(edge): Path<String>,
    Body(request): Body<PublishRequest>,
) -> Result<Json<Published>, ConfigError> {
    let mut client = connect_writer(&state).await?;
    let published = publish::publish(&mut client, &operator, &edge, request).await?;
    state.waiters.wake(&edge);
    Ok(Json(published))
}

async fn rollback(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path(edge): Path<String>,
    Body(request): Body<RollbackRequest>,
) -> Result<Json<Published>, ConfigError> {
    let mut client = connect_writer(&state).await?;
    let published = publish::rollback(&mut client, &operator, &edge, request).await?;
    state.waiters.wake(&edge);
    Ok(Json(published))
}

async fn create_edge(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Body(new): Body<NewEdge>,
) -> Created {
    let mut client = connect_writer(&state).await?;
    let written = catalog::create_edge(&mut client, &operator, new).await?;
    Ok((StatusCode::CREATED, Json(written)))
}

async fn update_edge(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path(edge): Path<String>,
    Body(patch): Body<EdgePatch>,
) -> Updated {
    let mut client = connect_writer(&state).await?;
    let written = catalog::update_edge(&mut client, &operator, &edge, patch).await?;
    Ok(Json(written))
}

async fn create_connection(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path(edge): Path<String>,
    Body(new): Body<NewConnection>,
) -> Created {
    let mut client = connect_writer(&state).await?;
    let written = catalog::create_connection(&mut client, &operator, &edge, new).await?;
    Ok((StatusCode::CREATED, Json(written)))
}

async fn update_connection(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path((edge, code)): Path<(String, String)>,
    Body(patch): Body<ConnectionPatch>,
) -> Updated {
    let mut client = connect_writer(&state).await?;
    let written = catalog::update_connection(&mut client, &operator, &edge, &code, patch).await?;
    Ok(Json(written))
}

async fn delete_connection(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path((edge, code)): Path<(String, String)>,
    query: Option<Query<DeleteQuery>>,
) -> Deleted {
    let revision = required_revision(query)?;
    let mut client = connect_writer(&state).await?;
    catalog::delete_connection(&mut client, &operator, &edge, &code, &revision).await?;
    Ok(Json(json!({"ok": true})))
}

async fn create_device(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path(edge): Path<String>,
    Body(new): Body<NewDevice>,
) -> Created {
    let mut client = connect_writer(&state).await?;
    let written = catalog::create_device(&mut client, &operator, &edge, new).await?;
    Ok((StatusCode::CREATED, Json(written)))
}

async fn update_device(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path((edge, code)): Path<(String, String)>,
    Body(patch): Body<DevicePatch>,
) -> Updated {
    let mut client = connect_writer(&state).await?;
    let written = catalog::update_device(&mut client, &operator, &edge, &code, patch).await?;
    Ok(Json(written))
}

async fn delete_device(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path((edge, code)): Path<(String, String)>,
    query: Option<Query<DeleteQuery>>,
) -> Deleted {
    let revision = required_revision(query)?;
    let mut client = connect_writer(&state).await?;
    catalog::delete_device(&mut client, &operator, &edge, &code, &revision).await?;
    Ok(Json(json!({"ok": true})))
}

async fn create_tag(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path(edge): Path<String>,
    Body(new): Body<NewTag>,
) -> Created {
    let mut client = connect_writer(&state).await?;
    let written = catalog::create_tag(&mut client, &operator, &edge, new).await?;
    Ok((StatusCode::CREATED, Json(written)))
}

async fn update_tag(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path((edge, code)): Path<(String, String)>,
    Body(patch): Body<TagPatch>,
) -> Updated {
    let mut client = connect_writer(&state).await?;
    let written = catalog::update_tag(&mut client, &operator, &edge, &code, patch).await?;
    Ok(Json(written))
}

async fn delete_tag(
    State(state): State<ApiState>,
    Operator(operator): Operator,
    Path((edge, code)): Path<(String, String)>,
    query: Option<Query<DeleteQuery>>,
) -> Deleted {
    let revision = required_revision(query)?;
    let mut client = connect_writer(&state).await?;
    catalog::delete_tag(&mut client, &operator, &edge, &code, &revision).await?;
    Ok(Json(json!({"ok": true})))
}
