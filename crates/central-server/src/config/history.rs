//! Que cambio en cada version y que cambiaria al volver a una.

use super::catalog_copy::{catalog_changes, catalog_hash, read_catalog, Catalog};
use super::review::{parse, payload_or_empty};
use super::{diff_payload, ConfigChange, ConfigError, PayloadMode};
use axum::http::StatusCode;
use serde::Serialize;
use serde_json::Value;
use tokio_postgres::{GenericClient, Row};
use tracing::error;

pub(super) struct StoredVersion {
    version: i32,
    pub(super) payload_json: String,
    /// `None` en las versiones guardadas antes de que existiera la copia.
    pub(super) catalog: Option<Catalog>,
}

impl StoredVersion {
    fn read(row: &Row, edge_code: &str) -> Result<Self, ConfigError> {
        let version = row.get(0);
        let catalog = row
            .get::<_, Option<Value>>(2)
            .map(serde_json::from_value)
            .transpose()
            .map_err(|e| {
                error!("config: unreadable catalog, edge={edge_code} version={version}: {e}");
                ConfigError::internal()
            })?;
        Ok(Self {
            version,
            payload_json: row.get(1),
            catalog,
        })
    }

    fn payload(&self, edge_code: &str) -> Result<Value, ConfigError> {
        parse(&self.payload_json, edge_code, Some(self.version))
    }
}

/// Las versiones hasta `version` inclusive, de la mas nueva a la mas vieja.
async fn versions_until<C: GenericClient>(
    c: &C,
    edge_id: i64,
    edge_code: &str,
    version: i32,
    limit: i64,
) -> Result<Vec<StoredVersion>, ConfigError> {
    c.query(
        "SELECT version, payload_json, catalog_json FROM edge_config_versions
         WHERE edge_id = $1 AND version <= $2 ORDER BY version DESC LIMIT $3",
        &[&edge_id, &version, &limit],
    )
    .await?
    .iter()
    .map(|row| StoredVersion::read(row, edge_code))
    .collect()
}

fn missing(version: i32) -> ConfigError {
    ConfigError::new(
        StatusCode::NOT_FOUND,
        "not_found",
        format!("No existe la versión {version} de este edge."),
    )
}

pub(super) async fn stored_version<C: GenericClient>(
    c: &C,
    edge_id: i64,
    edge_code: &str,
    version: i32,
) -> Result<StoredVersion, ConfigError> {
    versions_until(c, edge_id, edge_code, version, 1)
        .await?
        .into_iter()
        .find(|stored| stored.version == version)
        .ok_or_else(|| missing(version))
}

#[derive(Debug, Serialize)]
pub struct VersionChanges {
    /// Con cual se compara; `None` en la primera, que no tiene cambios que mostrar.
    pub previous_version: Option<i32>,
    pub changes: Vec<ConfigChange>,
    /// Los que el edge no recibe. `None` si falta la copia del catalogo de alguna de las dos.
    pub catalog_changes: Option<Vec<ConfigChange>>,
}

pub(super) async fn version_changes<C: GenericClient>(
    c: &C,
    edge_id: i64,
    edge_code: &str,
    version: i32,
) -> Result<VersionChanges, ConfigError> {
    let found = versions_until(c, edge_id, edge_code, version, 2).await?;
    let mut found = found.iter();
    let this = found
        .next()
        .filter(|stored| stored.version == version)
        .ok_or_else(|| missing(version))?;
    let Some(previous) = found.next() else {
        return Ok(VersionChanges {
            previous_version: None,
            changes: Vec::new(),
            catalog_changes: Some(Vec::new()),
        });
    };
    Ok(VersionChanges {
        previous_version: Some(previous.version),
        changes: diff_payload(&previous.payload(edge_code)?, &this.payload(edge_code)?),
        catalog_changes: both(&previous.catalog, &this.catalog),
    })
}

fn both(before: &Option<Catalog>, after: &Option<Catalog>) -> Option<Vec<ConfigChange>> {
    Some(catalog_changes(before.as_ref()?, after.as_ref()?))
}

#[derive(Debug, Serialize)]
pub struct RollbackPreview {
    pub current_version: i32,
    /// De la version vigente a la elegida.
    pub changes: Vec<ConfigChange>,
    pub catalog_changes: Option<Vec<ConfigChange>>,
    /// Lo editado y todavia no aplicado, que se pierde al volver.
    pub discarded: Vec<ConfigChange>,
    /// `false`: la version no tiene copia del catalogo y el borrador queda como esta.
    pub restores_draft: bool,
    /// Para confirmar; `None` si el borrador no se toca.
    pub draft_hash: Option<String>,
}

pub(super) async fn rollback_preview<C: GenericClient>(
    c: &C,
    edge_id: i64,
    edge_code: &str,
    version: i32,
) -> Result<RollbackPreview, ConfigError> {
    let target = stored_version(c, edge_id, edge_code, version).await?;
    let current = versions_until(c, edge_id, edge_code, i32::MAX, 1)
        .await?
        .pop()
        .ok_or_else(|| missing(version))?;
    let published = current.payload(edge_code)?;
    let restores_draft = target.catalog.is_some();
    let (mut discarded, mut draft_hash) = (Vec::new(), None);
    if restores_draft {
        let draft = payload_or_empty(c, edge_code, PayloadMode::Draft).await?;
        discarded = diff_payload(&published, &parse(&draft, edge_code, None)?);
        let draft = read_catalog(c, edge_id).await?;
        draft_hash = Some(catalog_hash(&draft));
        discarded.extend(both(&current.catalog, &Some(draft)).unwrap_or_default());
    }
    Ok(RollbackPreview {
        current_version: current.version,
        changes: diff_payload(&published, &target.payload(edge_code)?),
        catalog_changes: both(&current.catalog, &target.catalog),
        discarded,
        restores_draft,
        draft_hash,
    })
}
