//! Configuracion de los edges: el catalogo es el borrador y `edge_config_versions` lo publicado.

mod auth;
mod catalog;
mod diff;
mod error;
mod payload;
mod review;
mod routes;
mod tree;
mod validate;
mod versions;

pub use auth::{ConfigEditSettings, Operator};
pub use catalog::merge_patch;
pub use diff::{diff_payload, ConfigChange, FieldChange};
pub use error::ConfigError;
pub use payload::{build_payload, payload_hash, PayloadMode};
pub use review::ConfigReview;
pub use routes::router;
pub use validate::{validate_payload, ConfigIssue};
pub use versions::{ensure_baseline, latest_version, ConfigVersion};

pub(crate) use payload::to_hex;
