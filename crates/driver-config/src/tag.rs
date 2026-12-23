//! Tipo de valor y modo de actualizacion de un tag.

use domain::error::DomainError;
use domain::tag::{TagUpdateMode, TagValueType};

pub fn parse_value_type(input: &str) -> Result<TagValueType, DomainError> {
    match input.trim().to_ascii_lowercase().as_str() {
        "float" => Ok(TagValueType::Float),
        "integer" | "int" => Ok(TagValueType::Integer),
        "bool" | "boolean" => Ok(TagValueType::Boolean),
        "string" | "str" => Ok(TagValueType::String),
        other => Err(DomainError::ConfigurationError(format!("unsupported tag value_type '{}'", other))),
    }
}

pub fn parse_update_mode(mode: Option<&str>, interval_ms: Option<u64>) -> Result<TagUpdateMode, DomainError> {
    let m = mode.unwrap_or("polling").trim().to_ascii_lowercase();
    let interval = interval_ms.unwrap_or(1000);
    match m.as_str() {
        "polling" => Ok(TagUpdateMode::Polling { interval_ms: interval }),
        "on_change" | "onchange" => Ok(TagUpdateMode::OnChange),
        "on_message" | "onmessage" => Ok(TagUpdateMode::OnMessage),
        "polling_on_change" | "pollingonchange" => {
            Ok(TagUpdateMode::PollingOnChange { interval_ms: interval })
        }
        other => Err(DomainError::ConfigurationError(format!("unsupported update_mode '{}'", other))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tipo_y_modo() {
        assert!(parse_value_type("decimal").is_err());
        assert!(parse_update_mode(Some("on_message"), None).is_ok());
    }

    #[test]
    fn test_parse_update_mode_defaults_polling() {
        let m = parse_update_mode(None, None).unwrap();
        match m {
            TagUpdateMode::Polling { interval_ms } => assert_eq!(interval_ms, 1000),
            _ => panic!("expected polling"),
        }
    }

    #[test]
    fn test_parse_update_mode_on_message() {
        let m = parse_update_mode(Some("on_message"), None).unwrap();
        match m {
            TagUpdateMode::OnMessage => {}
            _ => panic!("expected on_message"),
        }
    }
}
