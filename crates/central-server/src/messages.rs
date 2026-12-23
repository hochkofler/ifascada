use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TagTelemetryMessage {
    pub schema_version: u16,
    pub source: String,
    pub tag_id: String,
    pub value: Value,
    pub quality: Value,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WriteAckMessage {
    pub schema_version: u16,
    pub source: String,
    pub tag_id: Option<String>,
    pub command_id: Option<String>,
    pub success: bool,
    pub reason: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ActionResultMessage {
    pub schema_version: u16,
    pub source: String,
    pub request_id: Option<String>,
    pub action_type: String,
    pub accepted: bool,
    pub reason: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ActionAuditMessage {
    pub schema_version: u16,
    pub source: String,
    pub request_id: Option<String>,
    pub action_type: String,
    pub outcome: String,
    pub reason: Option<String>,
    #[serde(default)]
    pub payload: Option<Value>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WriteAuditMessage {
    pub schema_version: u16,
    pub source: String,
    pub connection_id: Option<String>,
    pub tag_id: String,
    pub command_id: Option<String>,
    pub value: Value,
    pub outcome: String,
    pub reason: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HealthRuntimeMessage {
    pub schema_version: u16,
    pub source: String,
    pub status: String,
    pub outbox_depth: usize,
    pub outbox_oldest_age_secs: Option<u64>,
    #[serde(default)]
    pub config_hash: Option<String>,
    #[serde(default)]
    pub config_sync_state: Option<String>,
    #[serde(default)]
    pub config_target_hash: Option<String>,
    #[serde(default)]
    pub config_last_check_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supported_drivers: Option<Vec<String>>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ConfigApplyResultMessage {
    pub schema_version: u16,
    pub source: String,
    #[serde(default)]
    pub request_id: Option<String>,
    pub accepted: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub current_config_hash: Option<String>,
    #[serde(default)]
    pub target_config_hash: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ConnectionStateMessage {
    pub schema_version: u16,
    pub source: String,
    pub connection_id: String,
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DeviceConnectionStateMessage {
    pub schema_version: u16,
    pub source: String,
    pub connection_id: String,
    pub device_id: String,
    #[serde(default)]
    pub tag_id: Option<String>,
    pub state: String,
    #[serde(default)]
    pub reason: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ControlResetResultMessage {
    pub schema_version: u16,
    pub source: String,
    #[serde(default)]
    pub request_id: Option<String>,
    pub accepted: bool,
    #[serde(default)]
    pub reason: Option<String>,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AlertRuntimeMessage {
    pub schema_version: u16,
    pub source: String,
    pub severity: String,
    pub alert_type: String,
    pub state: String,
    pub message: String,
    pub timestamp: DateTime<Utc>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mensajes_de_agentes_viejos_siguen_validos() {
        let m: ConnectionStateMessage = serde_json::from_value(json!({
            "schema_version": 1, "source": "e", "connection_id": "c",
            "state": "Failed", "timestamp": "2026-12-23T00:00:00Z"
        }))
        .unwrap();
        assert_eq!(m.reason, None);

        let h: HealthRuntimeMessage = serde_json::from_value(json!({
            "schema_version": 1, "source": "e", "status": "ok", "outbox_depth": 0,
            "outbox_oldest_age_secs": null, "timestamp": "2026-12-23T00:00:00Z"
        }))
        .unwrap();
        assert_eq!(h.agent_version, None);
        assert_eq!(h.supported_drivers, None);
        // Los campos ausentes no aparecen como null en lo que se guarda.
        let stored = serde_json::to_value(&h).unwrap();
        assert!(stored.get("agent_version").is_none());
        assert!(stored.get("supported_drivers").is_none());
    }

    #[test]
    fn el_latido_conserva_version_y_drivers_al_guardarse() {
        let h: HealthRuntimeMessage = serde_json::from_value(json!({
            "schema_version": 1, "source": "e", "status": "ok", "outbox_depth": 0,
            "outbox_oldest_age_secs": null, "timestamp": "2026-12-23T00:00:00Z",
            "agent_version": "0.1.0+abc1234", "supported_drivers": ["S7", "ModbusTCP"]
        }))
        .unwrap();
        let stored = serde_json::to_value(&h).unwrap();
        assert_eq!(stored["agent_version"], "0.1.0+abc1234");
        assert_eq!(stored["supported_drivers"], json!(["S7", "ModbusTCP"]));
    }
}
