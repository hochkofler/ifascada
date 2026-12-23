//! En que punto esta la aplicacion de la ultima version publicada de un edge.

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;

/// Cuanto se espera el latido con la configuracion nueva tras recibir o completar el reinicio.
const RESTART_LIMIT_SECS: i64 = 180;
/// Cuanto se espera a que el supervisor recoja la orden.
const DELIVERY_LIMIT_SECS: i64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ApplyState {
    /// Nunca se publico: el edge recibe el catalogo en vivo.
    Unmanaged,
    Applied,
    Applying,
    /// Encendido, pero ningun supervisor recogio la orden: hay que reiniciarlo en la PC.
    WaitingRestart,
    /// Apagado: la toma al encender.
    WaitingEdge,
    /// Se reinicio y no volvio a informar con la configuracion publicada.
    NotApplied,
}

pub struct ApplyInput {
    pub published: Option<PublishedInfo>,
    /// El reinicio encolado por esa version; la version base no tiene.
    pub order: Option<OrderInfo>,
    pub reported_hash: Option<String>,
    pub last_health_at: Option<DateTime<Utc>>,
    pub edge_online: bool,
    pub now: DateTime<Utc>,
}

pub struct PublishedInfo {
    pub hash: String,
    pub is_baseline: bool,
    pub created_at: DateTime<Utc>,
}

pub struct OrderInfo {
    pub delivered_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
}

/// Las reglas van en orden: gana la primera que se cumple.
pub fn apply_state(i: &ApplyInput) -> ApplyState {
    let Some(published) = &i.published else {
        return ApplyState::Unmanaged;
    };
    let within = |since: DateTime<Utc>, secs| i.now - since <= Duration::seconds(secs);

    let same_hash = i
        .reported_hash
        .as_ref()
        .is_some_and(|hash| hash.eq_ignore_ascii_case(&published.hash));
    // Al volver a una version anterior, un latido viejo puede traer ese mismo hash.
    let reported_after = i.last_health_at.is_some_and(|at| at > published.created_at);
    if same_hash && (published.is_baseline || reported_after) {
        return ApplyState::Applied;
    }
    // Antes que «apagado»: un agente que no arranca tampoco envia latidos.
    if let Some(completed) = i.order.as_ref().and_then(|order| order.completed_at) {
        return if within(completed, RESTART_LIMIT_SECS) {
            ApplyState::Applying
        } else {
            ApplyState::NotApplied
        };
    }
    let delivered = i.order.as_ref().and_then(|order| order.delivered_at);
    if delivered.is_some_and(|at| within(at, RESTART_LIMIT_SECS)) {
        return ApplyState::Applying;
    }
    if !i.edge_online {
        return ApplyState::WaitingEdge;
    }
    let undelivered = i.order.is_some() && delivered.is_none();
    if undelivered && within(published.created_at, DELIVERY_LIMIT_SECS) {
        return ApplyState::Applying;
    }
    ApplyState::WaitingRestart
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use ApplyState::*;

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 23, 12, 0, 0).unwrap()
    }

    fn ago(secs: i64) -> DateTime<Utc> {
        now() - Duration::seconds(secs)
    }

    /// Publicada hace 10 s, con la orden sin recoger y un edge encendido que informa otra version.
    fn input() -> ApplyInput {
        ApplyInput {
            published: Some(PublishedInfo {
                hash: "nuevo".into(),
                is_baseline: false,
                created_at: ago(10),
            }),
            order: Some(OrderInfo {
                delivered_at: None,
                completed_at: None,
            }),
            reported_hash: Some("viejo".into()),
            last_health_at: Some(ago(5)),
            edge_online: true,
            now: now(),
        }
    }

    fn published_ago(i: &mut ApplyInput, secs: i64) {
        i.published.as_mut().unwrap().created_at = ago(secs);
    }

    fn order(delivered: Option<i64>, completed: Option<i64>) -> Option<OrderInfo> {
        Some(OrderInfo {
            delivered_at: delivered.map(ago),
            completed_at: completed.map(ago),
        })
    }

    #[test]
    fn sin_version_no_esta_administrado() {
        let mut i = input();
        i.published = None;
        i.order = None;
        assert_eq!(apply_state(&i), Unmanaged);
    }

    #[test]
    fn hash_igual_con_latido_posterior_es_aplicada() {
        let mut i = input();
        i.reported_hash = Some("nuevo".into());
        assert_eq!(apply_state(&i), Applied);
        // Lo informado vale aunque el edge se haya apagado despues o la orden siga abierta.
        i.edge_online = false;
        assert_eq!(apply_state(&i), Applied);
        published_ago(&mut i, 5000);
        i.order = order(Some(4000), Some(4000));
        assert_eq!(apply_state(&i), Applied);
    }

    #[test]
    fn version_base_con_hash_igual_es_aplicada_sin_latido_nuevo() {
        let mut i = input();
        i.published.as_mut().unwrap().is_baseline = true;
        i.order = None;
        i.reported_hash = Some("nuevo".into());
        i.last_health_at = Some(ago(9999));
        i.edge_online = false;
        assert_eq!(apply_state(&i), Applied);
    }

    #[test]
    fn latido_anterior_a_la_vuelta_atras_no_es_aplicada() {
        let mut i = input();
        i.reported_hash = Some("nuevo".into());
        i.last_health_at = Some(ago(11));
        assert_eq!(apply_state(&i), Applying);
        // Un latido del mismo instante tampoco es posterior.
        i.last_health_at = Some(ago(10));
        assert_eq!(apply_state(&i), Applying);
        i.last_health_at = None;
        assert_eq!(apply_state(&i), Applying);
        i.last_health_at = Some(ago(9));
        assert_eq!(apply_state(&i), Applied);
    }

    #[test]
    fn orden_completada_espera_180_segundos() {
        let mut i = input();
        published_ago(&mut i, 500);
        // La entrega vieja no cuenta: manda la confirmacion.
        for online in [true, false] {
            i.edge_online = online;
            i.order = order(Some(400), Some(180));
            assert_eq!(apply_state(&i), Applying, "online={online}");
            i.order = order(Some(400), Some(181));
            assert_eq!(apply_state(&i), NotApplied, "online={online}");
        }
        i.reported_hash = None;
        i.last_health_at = None;
        assert_eq!(apply_state(&i), NotApplied);
    }

    #[test]
    fn el_borde_cuenta_fracciones_de_segundo() {
        let mut i = input();
        i.order = order(None, Some(180));
        i.now += Duration::milliseconds(1);
        assert_eq!(apply_state(&i), NotApplied);
    }

    #[test]
    fn orden_entregada_espera_180_segundos() {
        let mut i = input();
        published_ago(&mut i, 500);
        i.order = order(Some(180), None);
        assert_eq!(apply_state(&i), Applying);
        // Reiniciando no hay latidos: puede figurar apagado.
        i.edge_online = false;
        assert_eq!(apply_state(&i), Applying);
        i.order = order(Some(181), None);
        assert_eq!(apply_state(&i), WaitingEdge);
        i.edge_online = true;
        assert_eq!(apply_state(&i), WaitingRestart);
    }

    #[test]
    fn edge_apagado_con_orden_sin_recoger() {
        let mut i = input();
        i.edge_online = false;
        assert_eq!(apply_state(&i), WaitingEdge);
        published_ago(&mut i, 5000);
        assert_eq!(apply_state(&i), WaitingEdge);
    }

    #[test]
    fn orden_sin_recoger_espera_60_segundos() {
        let mut i = input();
        published_ago(&mut i, 60);
        assert_eq!(apply_state(&i), Applying);
        published_ago(&mut i, 61);
        assert_eq!(apply_state(&i), WaitingRestart);
    }

    #[test]
    fn version_base_con_otro_hash_espera_un_reinicio() {
        let mut i = input();
        i.published.as_mut().unwrap().is_baseline = true;
        i.order = None;
        assert_eq!(apply_state(&i), WaitingRestart);
        i.edge_online = false;
        assert_eq!(apply_state(&i), WaitingEdge);
    }

    #[test]
    fn viaja_en_snake_case() {
        let all = [Unmanaged, Applied, Applying, WaitingRestart, WaitingEdge, NotApplied];
        assert_eq!(
            serde_json::to_value(all).unwrap(),
            serde_json::json!([
                "unmanaged", "applied", "applying", "waiting_restart", "waiting_edge", "not_applied"
            ])
        );
    }
}
