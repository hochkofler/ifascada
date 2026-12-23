//! Publicar el borrador y volver a una version anterior. Las dos encolan el reinicio del edge.

use super::catalog::{find_edge, Edit};
use super::catalog_copy::{catalog_hash, read_catalog, restore};
use super::history::stored_version;
use super::review::{parse, review_draft};
use super::versions::latest_version;
use super::{payload_hash, ConfigError};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use tokio_postgres::Client;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PublishRequest {
    /// El de la revision que vio quien publica.
    draft_hash: String,
    /// La version contra la que se comparo; `null` si el edge no tenia ninguna. Es obligatoria: una
    /// mismo borrador puede volver a armarse sobre otra version, y el hash solo no lo delata.
    #[serde(deserialize_with = "required")]
    base_version: Option<i32>,
    comment: Option<String>,
    #[serde(default)]
    confirm_drivers: bool,
}

/// Sin esto, serde toma un campo `Option` ausente por `null`.
fn required<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(deserializer)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RollbackRequest {
    version: i32,
    expected_version: i32,
    /// El de la vista previa: volver descarta el borrador, y quien confirma tuvo que verlo. `null`
    /// si la vista previa aviso que el borrador no se restaura.
    #[serde(deserialize_with = "required")]
    draft_hash: Option<String>,
    comment: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Published {
    version: i32,
    config_hash: String,
}

/// Una version sin su payload, para el historial.
#[derive(Debug, Serialize)]
pub struct VersionSummary {
    version: i32,
    kind: String,
    source_version: Option<i32>,
    config_hash: String,
    author: String,
    comment: Option<String>,
    created_at: DateTime<Utc>,
}

pub async fn list_versions(
    c: &Client,
    edge_code: &str,
) -> Result<Vec<VersionSummary>, ConfigError> {
    let edge = find_edge(c, edge_code, "").await?;
    let rows = c
        .query(
            "SELECT version, kind, source_version, config_hash, author, comment, created_at
             FROM edge_config_versions WHERE edge_id = $1 ORDER BY version DESC",
            &[&edge.id],
        )
        .await?;
    Ok(rows
        .iter()
        .map(|row| VersionSummary {
            version: row.get(0),
            kind: row.get(1),
            source_version: row.get(2),
            config_hash: row.get(3),
            author: row.get(4),
            comment: row.get(5),
            created_at: row.get(6),
        })
        .collect())
}

/// Quien llama debe despertar al supervisor cuando esto vuelve: la orden ya esta confirmada.
pub async fn publish(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    request: PublishRequest,
) -> Result<Published, ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    let current = latest_version(&edit.tx, edge_code)
        .await?
        .ok_or_else(ConfigError::internal)?;
    // La version base recien creada no la vio nadie: al revisar, el edge no tenia versiones.
    let reviewable = (!edit.baseline_created).then_some(current.version);
    if request.base_version != reviewable {
        return Err(ConfigError::conflict(
            "version_changed",
            "La versión vigente del edge cambió después de que revisó los cambios. Revíselos de nuevo antes de aplicarlos.",
        ));
    }
    let review = review_draft(&edit.tx, edit.edge.id, edge_code).await?;
    if review.draft_hash != request.draft_hash {
        return Err(ConfigError::conflict(
            "draft_changed",
            "La configuración cambió después de que la revisó. Revise los cambios de nuevo antes de aplicarlos.",
        ));
    }
    // El hash puede diferir sin cambios visibles: escribir un valor por defecto, por ejemplo.
    if review.changes.is_empty() && review.draft_hash == current.config_hash {
        return Err(ConfigError::conflict(
            "nothing_to_publish",
            "No hay cambios para aplicar: el edge ya tiene publicada esta configuración.",
        ));
    }
    if !review.issues.is_empty() {
        return Err(ConfigError::unprocessable(
            "invalid_draft",
            "La configuración tiene errores y no se aplicó. Corríjalos e intente de nuevo.",
        )
        .with("issues", json!(review.issues)));
    }

    let needed = drivers(&review.draft_json, edge_code)?;
    if !check_supported(&edit, &needed).await? && !request.confirm_drivers {
        let known = drivers(&current.payload_json, edge_code)?;
        let new: Vec<&String> = needed.difference(&known).collect();
        if !new.is_empty() {
            return Err(ConfigError::conflict(
                "confirm_drivers",
                "Este edge no informa qué drivers tiene y la configuración usa alguno nuevo para él. Si no lo tiene, no podrá arrancar. Confirme para continuar.",
            )
            .with("drivers", json!(new)));
        }
    }
    let new = NewVersion {
        kind: "publish",
        source_version: None,
        payload_json: &review.draft_json,
        catalog: Some(json!(read_catalog(&edit.tx, edit.edge.id).await?)),
        comment: request.comment,
    };
    store(edit, current.version, new).await
}

/// Publica de nuevo los bytes de una version anterior, sin validarlos con las reglas de hoy: el
/// edge ya funciono con ellos. El borrador vuelve al catalogo de esa version: si conservara los
/// cambios posteriores, aplicarlo desharia la vuelta. Ver `publish` sobre el aviso al supervisor.
pub async fn rollback(
    client: &mut Client,
    operator: &str,
    edge_code: &str,
    request: RollbackRequest,
) -> Result<Published, ConfigError> {
    let edit = Edit::begin(client, edge_code, operator).await?;
    let current = latest_version(&edit.tx, edge_code)
        .await?
        .ok_or_else(ConfigError::internal)?;
    if current.version != request.expected_version {
        return Err(ConfigError::conflict(
            "version_changed",
            "Se publicó otra versión después de que abrió esta página. Actualícela y vuelva a intentarlo.",
        ));
    }
    let source = stored_version(&edit.tx, edit.edge.id, edge_code, request.version).await?;
    let payload_json = source.payload_json;
    check_supported(&edit, &drivers(&payload_json, edge_code)?).await?;
    let mut catalog = None;
    if let Some(saved) = &source.catalog {
        let draft = read_catalog(&edit.tx, edit.edge.id).await?;
        if request.draft_hash.as_ref() != Some(&catalog_hash(&draft)) {
            return Err(ConfigError::conflict(
                "draft_changed",
                "La configuración sin aplicar cambió después de que la revisó. Revise de nuevo qué se va a descartar antes de volver.",
            ));
        }
        restore(&edit.tx, edit.edge.id, &draft, saved).await?;
        catalog = Some(json!(read_catalog(&edit.tx, edit.edge.id).await?));
    }
    let new = NewVersion {
        kind: "rollback",
        source_version: Some(request.version),
        payload_json: &payload_json,
        catalog,
        comment: request.comment,
    };
    store(edit, current.version, new).await
}

/// Los drivers de un payload, escritos como los va a buscar el agente (distingue mayusculas).
fn drivers(payload_json: &str, edge_code: &str) -> Result<BTreeSet<String>, ConfigError> {
    let payload = parse(payload_json, edge_code, None)?;
    Ok(payload["connections"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|connection| connection["driver_type"].as_str().map(str::to_string))
        .collect())
}

/// Rechaza los drivers que el ultimo latido no informa. `false`: el agente no informa la lista.
async fn check_supported(edit: &Edit<'_>, needed: &BTreeSet<String>) -> Result<bool, ConfigError> {
    let reported = edit
        .tx
        .query_opt(
            "SELECT payload_json->'supported_drivers' FROM edge_health_events
             WHERE edge_id = $1 AND ts <= NOW() ORDER BY ts DESC LIMIT 1",
            &[&edit.edge.id],
        )
        .await?
        .and_then(|row| row.get::<_, Option<Value>>(0));
    let Some(reported) = reported.as_ref().and_then(Value::as_array) else {
        return Ok(false);
    };
    let missing: Vec<&String> = needed
        .iter()
        .filter(|driver| !reported.iter().any(|r| r == driver.as_str()))
        .collect();
    if missing.is_empty() {
        return Ok(true);
    }
    Err(ConfigError::unprocessable(
        "unsupported_driver",
        "El programa instalado en este edge no tiene alguno de los drivers que usa la configuración. Actualícelo antes de aplicarla.",
    )
    .with("drivers", json!(missing)))
}

struct NewVersion<'a> {
    kind: &'static str,
    source_version: Option<i32>,
    payload_json: &'a str,
    /// `None`: no se sabe que catalogo corresponde al payload.
    catalog: Option<Value>,
    comment: Option<String>,
}

/// Version, orden de reinicio y auditoria, en la transaccion de `edit`.
async fn store(
    edit: Edit<'_>,
    current: i32,
    new: NewVersion<'_>,
) -> Result<Published, ConfigError> {
    let edge_code = edit.edge_code;
    let version = current + 1;
    let config_hash = payload_hash(new.payload_json);
    let request_id = format!("cfg-{edge_code}-v{version}");
    let comment = new
        .comment
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());

    // Un solo reinicio alcanza: el edge toma la ultima version. Se reconocen por el historial y no
    // por el prefijo, que tambien puede tener un reinicio manual.
    edit.tx
        .execute(
            "UPDATE edge_control_command SET completed_at = clock_timestamp()
             WHERE edge_code = $1 AND delivered_at IS NULL AND completed_at IS NULL
               AND request_id IN (SELECT restart_request_id FROM edge_config_versions
                                  WHERE edge_id = $2 AND restart_request_id IS NOT NULL)",
            &[&edge_code, &edit.edge.id],
        )
        .await?;
    // `clock_timestamp()` y no `now()`: la espera del bloqueo no cuenta como tiempo publicado.
    edit.tx
        .execute(
            "INSERT INTO edge_config_versions
             (edge_id, version, kind, source_version, payload_json, config_hash, author, comment,
              restart_request_id, catalog_json, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp())",
            &[
                &edit.edge.id,
                &version,
                &new.kind,
                &new.source_version,
                &new.payload_json,
                &config_hash,
                &edit.operator,
                &comment,
                &request_id,
                &new.catalog,
            ],
        )
        .await?;
    // `/api/edges/reset` acepta cualquier request_id: si alguien ya uso este, se vuelve a abrir.
    edit.tx
        .execute(
            "INSERT INTO edge_control_command
             (edge_code, request_id, kind, reason, operator, requested_at)
             VALUES ($1, $2, 'restart', $3, $4, clock_timestamp())
             ON CONFLICT (edge_code, request_id) DO UPDATE
             SET kind = EXCLUDED.kind, reason = EXCLUDED.reason, operator = EXCLUDED.operator,
                 requested_at = EXCLUDED.requested_at, delivered_at = NULL, completed_at = NULL",
            &[
                &edge_code,
                &request_id,
                &format!("Aplicar configuración, versión {version}"),
                &edit.operator,
            ],
        )
        .await?;
    let after = json!({"version": version, "source_version": new.source_version,
                       "config_hash": config_hash, "comment": comment});
    edit.finish(new.kind, "edge", edge_code, Some(json!({"version": current})), Some(after))
        .await?;
    Ok(Published {
        version,
        config_hash,
    })
}
