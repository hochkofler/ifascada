use super::ConfigError;
use crate::api::ApiState;
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::StatusCode;
use percent_encoding::percent_decode;
use sha2::{Digest, Sha256};

/// Edicion del catalogo. Sin clave (o sin base) queda deshabilitada; ver sigue siendo libre.
#[derive(Clone, Default)]
pub struct ConfigEditSettings {
    pub dsn: Option<String>,
    pub edit_key: Option<String>,
}

/// Quien edita, segun `x-config-operator`. Extraerlo exige la clave: toda ruta de escritura
/// lo pide.
pub struct Operator(pub String);

#[axum::async_trait]
impl FromRequestParts<ApiState> for Operator {
    type Rejection = ConfigError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &ApiState,
    ) -> Result<Self, Self::Rejection> {
        let edit_key = state
            .config
            .edit_key
            .as_deref()
            .filter(|key| !key.trim().is_empty() && state.config.dsn.is_some())
            .ok_or_else(|| {
                ConfigError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "edit_disabled",
                    "La edición de la configuración está deshabilitada en el servidor central.",
                )
            })?;

        let sent = parts.headers.get("x-config-key").map(|v| v.as_bytes());
        // Se comparan los resumenes para que la duracion no dependa de cuanto coincide la clave.
        if sent.map(Sha256::digest) != Some(Sha256::digest(edit_key.as_bytes())) {
            return Err(ConfigError::new(
                StatusCode::UNAUTHORIZED,
                "bad_key",
                "La clave de edición no es correcta.",
            ));
        }

        parts
            .headers
            .get("x-config-operator")
            .and_then(|v| percent_decode(v.as_bytes()).decode_utf8().ok())
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
            .map(Self)
            .ok_or_else(|| {
                ConfigError::unprocessable(
                    "operator_required",
                    "Indique el nombre de la persona que hace el cambio.",
                )
            })
    }
}
