//! Configuracion de los edges: el catalogo es el borrador y `edge_config_versions` lo publicado.

mod payload;
mod versions;

pub use payload::{build_payload, payload_hash, PayloadMode};
pub use versions::{ensure_baseline, latest_version, ConfigVersion};

pub(crate) use payload::to_hex;
