use async_trait::async_trait;
use domain::driver::{ConnectionState, DriverConnection};
use domain::error::DomainError;
use domain::id::TagId;
use domain::tag::TagValue;
use rand::Rng;
use serde::Deserialize;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tokio::time::sleep;

/// Optional per-tag behaviour (`transport.profiles.<tag_id>`), for simulating real
/// instruments instead of the legacy ramp:
/// - `{"constant": 1}`: always that value (integer stays integer).
/// - `{"base": 25.0, "amplitude": 1.5, "period_s": 900, "phase_s": 0, "noise": 0.2, "decimals": 1}`:
///   slow sine around `base` plus uniform noise in `[-noise, noise]`.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
enum SimProfile {
    Constant {
        constant: serde_json::Number,
    },
    Wave {
        base: f64,
        #[serde(default)]
        amplitude: f64,
        #[serde(default = "default_period_s")]
        period_s: f64,
        #[serde(default)]
        phase_s: f64,
        #[serde(default)]
        noise: f64,
        #[serde(default = "default_decimals")]
        decimals: i32,
    },
}

fn default_period_s() -> f64 {
    600.0
}
fn default_decimals() -> i32 {
    2
}

impl SimProfile {
    /// `noise_sample` is in `[-1, 1]`; kept as a parameter so the shape is testable.
    fn value_at(&self, elapsed_s: f64, noise_sample: f64) -> TagValue {
        match self {
            SimProfile::Constant { constant } => match constant.as_i64() {
                Some(i) => TagValue::Integer(i),
                None => TagValue::Float(constant.as_f64().unwrap_or(0.0)),
            },
            SimProfile::Wave { base, amplitude, period_s, phase_s, noise, decimals } => {
                let angle = std::f64::consts::TAU * (elapsed_s + phase_s) / period_s.max(1.0);
                let raw = base + amplitude * angle.sin() + noise * noise_sample;
                let scale = 10f64.powi((*decimals).clamp(0, 6));
                TagValue::Float((raw * scale).round() / scale)
            }
        }
    }
}

pub struct SimulatorDriver {
    state: ConnectionState,
    tag_values: HashMap<TagId, TagValue>,
    profiles: HashMap<TagId, SimProfile>,
    started: Instant,
    tick: f64,
}

impl SimulatorDriver {
    pub fn new() -> Self {
        Self::with_tags(Vec::new())
    }

    pub fn with_tags(tag_ids: Vec<TagId>) -> Self {
        let mut tag_values = HashMap::new();
        for tag_id in tag_ids {
            tag_values.insert(tag_id, TagValue::Float(0.0));
        }

        Self {
            state: ConnectionState::Disconnected,
            tag_values,
            profiles: HashMap::new(),
            started: Instant::now(),
            tick: 0.0,
        }
    }

    fn with_profiles(mut self, profiles: HashMap<TagId, SimProfile>) -> Self {
        for tag_id in profiles.keys() {
            self.tag_values.remove(tag_id);
        }
        self.profiles = profiles;
        self
    }
}

#[async_trait]
impl DriverConnection for SimulatorDriver {
    async fn connect(&mut self) -> Result<(), DomainError> {
        self.state = ConnectionState::Connecting;
        sleep(Duration::from_millis(100)).await;
        self.state = ConnectionState::Connected;
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), DomainError> {
        self.state = ConnectionState::Disconnected;
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.state == ConnectionState::Connected
    }

    fn state(&self) -> ConnectionState {
        self.state
    }

    async fn poll(&mut self) -> Result<Vec<(TagId, Result<TagValue, DomainError>)>, DomainError> {
        if !self.is_connected() {
            return Err(DomainError::DriverError("Not connected".into()));
        }

        self.tick += 1.0;
        let mut out = Vec::with_capacity(self.tag_values.len());

        for (tag_id, current) in &mut self.tag_values {
            let next = match current {
                TagValue::Float(v) => {
                    // Simple deterministic wave-ish progression for stable tests.
                    let value = if self.tick % 20.0 < 10.0 {
                        *v + 1.0
                    } else {
                        *v - 1.0
                    };
                    TagValue::Float(value)
                }
                TagValue::Integer(v) => TagValue::Integer(*v + 1),
                TagValue::Boolean(v) => TagValue::Boolean(!*v),
                TagValue::String(v) => TagValue::String(format!("{v}.{}", self.tick as i64)),
            };

            *current = next.clone();
            out.push((tag_id.clone(), Ok(next)));
        }

        let elapsed_s = self.started.elapsed().as_secs_f64();
        let mut rng = rand::thread_rng();
        for (tag_id, profile) in &self.profiles {
            let value = profile.value_at(elapsed_s, rng.gen_range(-1.0..=1.0));
            out.push((tag_id.clone(), Ok(value)));
        }

        Ok(out)
    }

    async fn write(&mut self, _tag_id: TagId, _value: TagValue) -> Result<(), DomainError> {
        Ok(())
    }
}

pub struct SimulatorFactory;

impl application::runtime::DriverFactory for SimulatorFactory {
    fn create(&self, connection: &domain::connection::Connection) -> Box<dyn DriverConnection> {
        let tag_ids = connection
            .config
            .transport
            .get("tag_ids")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str())
                    .map(TagId::new)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();

        let profiles = connection
            .config
            .transport
            .get("profiles")
            .and_then(|v| v.as_object())
            .map(|obj| {
                obj.iter()
                    .filter_map(|(tag_id, raw)| match serde_json::from_value::<SimProfile>(raw.clone()) {
                        Ok(p) => Some((TagId::new(tag_id), p)),
                        Err(e) => {
                            tracing::warn!("ignoring invalid simulator profile for '{}': {}", tag_id, e);
                            None
                        }
                    })
                    .collect::<HashMap<_, _>>()
            })
            .unwrap_or_default();

        Box::new(SimulatorDriver::with_tags(tag_ids).with_profiles(profiles))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn profile(v: serde_json::Value) -> SimProfile {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn wave_profile_without_amplitude_or_noise_returns_base() {
        let p = profile(json!({"base": 25.0}));
        assert_eq!(p.value_at(123.0, 0.7), TagValue::Float(25.0));
    }

    #[test]
    fn wave_profile_peaks_a_quarter_period_in() {
        let p = profile(json!({"base": 25.0, "amplitude": 2.0, "period_s": 400.0}));
        assert_eq!(p.value_at(100.0, 0.0), TagValue::Float(27.0));
        assert_eq!(p.value_at(300.0, 0.0), TagValue::Float(23.0));
    }

    #[test]
    fn wave_profile_noise_is_scaled_and_rounded() {
        let p = profile(json!({"base": 60.0, "noise": 0.5, "decimals": 1}));
        assert_eq!(p.value_at(0.0, 1.0), TagValue::Float(60.5));
        assert_eq!(p.value_at(0.0, -0.5), TagValue::Float(59.8));
    }

    #[test]
    fn constant_profile_keeps_integer_values() {
        let p = profile(json!({"constant": 1}));
        assert_eq!(p.value_at(999.0, 0.3), TagValue::Integer(1));
        let p = profile(json!({"constant": 0.5}));
        assert_eq!(p.value_at(999.0, 0.3), TagValue::Float(0.5));
    }

    #[tokio::test]
    async fn factory_includes_profiled_tags_and_keeps_legacy_ramp() {
        let conn = domain::connection::Connection::new(
            domain::id::ConnectionId::new("sim"),
            "sim".to_string(),
            domain::DriverType::new("Simulator").unwrap(),
            json!({
                "tag_ids": ["legacy"],
                "profiles": {"temp": {"base": 25.0}, "vis": {"constant": 1}}
            }),
        );
        let mut d = application::runtime::DriverFactory::create(&SimulatorFactory, &conn);
        d.connect().await.unwrap();
        let mut got: HashMap<String, TagValue> = d
            .poll()
            .await
            .unwrap()
            .into_iter()
            .map(|(id, v)| (id.as_str().to_string(), v.unwrap()))
            .collect();
        assert_eq!(got.remove("legacy"), Some(TagValue::Float(1.0)));
        assert_eq!(got.remove("temp"), Some(TagValue::Float(25.0)));
        assert_eq!(got.remove("vis"), Some(TagValue::Integer(1)));
        assert!(got.is_empty());
    }
}
