use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use tokio_postgres::error::SqlState;
use tracing::error;

/// Error de `/api/config`: el `message` lo lee personal de planta y no lleva detalles internos.
#[derive(Debug, Clone)]
pub struct ConfigError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    /// Un dato mas del cuerpo, junto a `code` y `message`.
    extra: Option<(&'static str, Value)>,
}

impl ConfigError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            extra: None,
        }
    }

    pub(super) fn with(mut self, field: &'static str, value: Value) -> Self {
        self.extra = Some((field, value));
        self
    }

    pub(super) fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, code, message)
    }

    pub(super) fn unprocessable(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, code, message)
    }

    pub(super) fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "El servidor central no pudo completar la operación. Intente de nuevo en unos momentos.",
        )
    }
}

impl IntoResponse for ConfigError {
    fn into_response(self) -> Response {
        let mut body = json!({"code": self.code, "message": self.message});
        if let Some((field, value)) = self.extra {
            body[field] = value;
        }
        (self.status, Json(body)).into_response()
    }
}

impl From<tokio_postgres::Error> for ConfigError {
    fn from(e: tokio_postgres::Error) -> Self {
        let Some(db) = e.as_db_error() else {
            error!("config: database error: {}", e);
            return Self::internal();
        };
        let state = db.code();
        if *state == SqlState::UNIQUE_VIOLATION {
            return if db.constraint() == Some("ux_tags_tag_code_canonical") {
                Self::conflict(
                    "duplicate_canonical",
                    "Ya existe otro tag con ese código canónico.",
                )
            } else {
                Self::conflict("duplicate_code", "Ese código ya está en uso.")
            };
        }
        if *state == SqlState::FOREIGN_KEY_VIOLATION {
            return Self::conflict(
                "has_dependencies",
                "No se puede borrar porque tiene elementos o historial asociados. Desactívelo en su lugar.",
            );
        }
        // Vencio lock_timeout o statement_timeout: ver `begin_transaction`.
        if *state == SqlState::LOCK_NOT_AVAILABLE || *state == SqlState::QUERY_CANCELED {
            return Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "busy",
                "Otra operación está usando esta configuración y el cambio no se guardó. Espere unos segundos e intente de nuevo.",
            );
        }
        // Clase 22: el valor no es representable en la base (por ejemplo, un caracter nulo).
        if state.code().starts_with("22") {
            return Self::unprocessable(
                "invalid_request",
                "Alguno de los valores enviados no se puede guardar. Revise los datos.",
            );
        }
        error!("config: database error, sqlstate {}", state.code());
        Self::internal()
    }
}
