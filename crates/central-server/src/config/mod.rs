//! Configuracion de los edges: el catalogo es el borrador y `edge_config_versions` lo publicado.

mod apply_state;
mod auth;
mod catalog;
mod catalog_copy;
mod diff;
mod error;
mod history;
mod payload;
mod publish;
mod review;
mod routes;
mod tree;
mod validate;
mod versions;

pub use apply_state::{apply_state, ApplyInput, ApplyState, OrderInfo, PublishedInfo};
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
