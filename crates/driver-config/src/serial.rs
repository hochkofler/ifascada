//! Parametros de SerialAscii: modos de salida, tramas y parser.

use domain::error::DomainError;
use regex::Regex;
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Deserialize)]
pub struct FrameConfig {
    #[serde(default = "default_frame_mode")]
    pub mode: String,
    #[serde(default = "default_terminator")]
    pub terminator: String,
    #[serde(default = "default_max_frame_len")]
    pub max_len: usize,
    #[serde(default)]
    pub start_regex: Option<String>,
    #[serde(default)]
    pub end_regex: Option<String>,
}

impl Default for FrameConfig {
    fn default() -> Self {
        Self {
            mode: default_frame_mode(),
            terminator: default_terminator(),
            max_len: default_max_frame_len(),
            start_regex: None,
            end_regex: None,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct ParserConfig {
    #[serde(default = "default_parser_version")]
    pub version: u8,
    #[serde(default = "default_scale_regex")]
    pub regex: String,
    #[serde(default = "default_sign_group")]
    pub sign_group: usize,
    #[serde(default = "default_value_group")]
    pub value_group: usize,
    #[serde(default = "default_unit_group")]
    pub unit_group: usize,
    #[serde(default)]
    pub fields: HashMap<String, FieldParserConfig>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FieldParserConfig {
    pub regex: String,
    #[serde(default = "default_value_group")]
    pub value_group: usize,
    #[serde(default)]
    pub unit_group: Option<usize>,
    #[serde(default = "default_field_value_type")]
    pub value_type: String,
    #[serde(default)]
    pub required: bool,
}

impl Default for ParserConfig {
    fn default() -> Self {
        Self {
            version: default_parser_version(),
            regex: default_scale_regex(),
            sign_group: default_sign_group(),
            value_group: default_value_group(),
            unit_group: default_unit_group(),
            fields: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SerialOutputMode {
    Compound,
    Value,
    Unit,
    Raw,
    Field(String),
}

#[derive(Debug)]
pub enum CompiledParser {
    Legacy(Regex),
    Fields(HashMap<String, CompiledField>),
}

#[derive(Debug)]
pub enum CompiledFrame {
    Line,
    Block { start: Regex, end: Regex },
}

#[derive(Debug)]
pub struct CompiledField {
    pub regex: Regex,
    pub value_group: usize,
    pub unit_group: Option<usize>,
    pub value_type: FieldValueType,
    pub required: bool,
}

#[derive(Debug, Clone, Copy)]
pub enum FieldValueType {
    Float,
    Integer,
    String,
    Boolean,
}

fn default_frame_mode() -> String {
    "line".to_string()
}
fn default_terminator() -> String {
    "\r\n".to_string()
}
fn default_max_frame_len() -> usize {
    128
}
pub fn default_scale_regex() -> String {
    r"^\s*([+-])?\s*(\d+(?:\.\d+)?)\s*([A-Za-z]+)\s*$".to_string()
}
fn default_sign_group() -> usize {
    1
}
fn default_value_group() -> usize {
    2
}
fn default_unit_group() -> usize {
    3
}
fn default_parser_version() -> u8 {
    1
}

fn default_field_value_type() -> String {
    "float".to_string()
}

pub fn parse_output_mode(source: &str) -> Result<SerialOutputMode, DomainError> {
    let normalized = source.trim().to_ascii_lowercase();
    if let Some(name) = normalized.strip_prefix("field:") {
        if !name.is_empty() {
            return Ok(SerialOutputMode::Field(name.to_string()));
        }
    }
    match normalized.as_str() {
        "scale:compound" | "compound" => Ok(SerialOutputMode::Compound),
        "scale:value" | "value" => Ok(SerialOutputMode::Value),
        "scale:unit" | "unit" => Ok(SerialOutputMode::Unit),
        "scale:raw" | "raw" => Ok(SerialOutputMode::Raw),
        other => Err(DomainError::ConfigurationError(format!(
            "unsupported serial output mode '{}'",
            other
        ))),
    }
}

pub fn compile_frame(config: &FrameConfig) -> Result<CompiledFrame, DomainError> {
    match config.mode.trim().to_ascii_lowercase().as_str() {
        "line" => {
            if config.terminator.is_empty() {
                return Err(DomainError::ConfigurationError(
                    "serial frame terminator cannot be empty".to_string(),
                ));
            }
            Ok(CompiledFrame::Line)
        }
        "block" => {
            let start_pattern = config.start_regex.as_deref().ok_or_else(|| {
                DomainError::ConfigurationError(
                    "serial block frame requires start_regex".to_string(),
                )
            })?;
            let end_pattern = config.end_regex.as_deref().ok_or_else(|| {
                DomainError::ConfigurationError("serial block frame requires end_regex".to_string())
            })?;
            if start_pattern.trim().is_empty() {
                return Err(DomainError::ConfigurationError(
                    "serial block start_regex cannot be empty".to_string(),
                ));
            }
            if end_pattern.trim().is_empty() {
                return Err(DomainError::ConfigurationError(
                    "serial block end_regex cannot be empty".to_string(),
                ));
            }
            let start = Regex::new(start_pattern).map_err(|e| {
                DomainError::ConfigurationError(format!("invalid serial block start_regex: {}", e))
            })?;
            let end = Regex::new(end_pattern).map_err(|e| {
                DomainError::ConfigurationError(format!("invalid serial block end_regex: {}", e))
            })?;
            Ok(CompiledFrame::Block { start, end })
        }
        other => Err(DomainError::ConfigurationError(format!(
            "unsupported serial frame mode '{}'",
            other
        ))),
    }
}

pub fn compile_parser(config: &ParserConfig) -> Result<CompiledParser, DomainError> {
    match config.version {
        1 => Regex::new(&config.regex)
            .map(CompiledParser::Legacy)
            .map_err(|e| {
                DomainError::ConfigurationError(format!("invalid serial parser regex: {}", e))
            }),
        2 => {
            if config.fields.is_empty() {
                return Err(DomainError::ConfigurationError(
                    "serial parser version 2 requires at least one field".to_string(),
                ));
            }
            let mut fields = HashMap::with_capacity(config.fields.len());
            for (name, field) in &config.fields {
                let regex = Regex::new(&field.regex).map_err(|e| {
                    DomainError::ConfigurationError(format!(
                        "invalid regex for serial parser field '{}': {}",
                        name, e
                    ))
                })?;
                validate_capture_group(name, "value_group", field.value_group, &regex)?;
                if let Some(group) = field.unit_group {
                    validate_capture_group(name, "unit_group", group, &regex)?;
                }
                let value_type = match field.value_type.trim().to_ascii_lowercase().as_str() {
                    "float" => FieldValueType::Float,
                    "integer" => FieldValueType::Integer,
                    "string" => FieldValueType::String,
                    "boolean" => FieldValueType::Boolean,
                    other => {
                        return Err(DomainError::ConfigurationError(format!(
                            "unsupported value_type '{}' for serial parser field '{}'",
                            other, name
                        )));
                    }
                };
                fields.insert(
                    name.to_ascii_lowercase(),
                    CompiledField {
                        regex,
                        value_group: field.value_group,
                        unit_group: field.unit_group,
                        value_type,
                        required: field.required,
                    },
                );
            }
            Ok(CompiledParser::Fields(fields))
        }
        version => Err(DomainError::ConfigurationError(format!(
            "unsupported serial parser version '{}'",
            version
        ))),
    }
}

fn validate_capture_group(
    field_name: &str,
    setting_name: &str,
    group: usize,
    regex: &Regex,
) -> Result<(), DomainError> {
    if group >= regex.captures_len() {
        return Err(DomainError::ConfigurationError(format!(
            "{} {} does not exist for serial parser field '{}'",
            setting_name, group, field_name
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serial_modos() {
        assert!(parse_output_mode("scale:compound").is_ok());
        assert!(parse_output_mode("otro").is_err());
    }

    #[test]
    fn test_parse_output_mode_compound() {
        assert_eq!(
            parse_output_mode("scale:compound").unwrap(),
            SerialOutputMode::Compound
        );
        assert_eq!(parse_output_mode("unit").unwrap(), SerialOutputMode::Unit);
    }

    #[test]
    fn test_block_frame_rejects_empty_boundary_regex() {
        let config: FrameConfig = serde_json::from_value(json!({
            "mode": "block",
            "start_regex": "",
            "end_regex": "END"
        }))
        .unwrap();

        let error = compile_frame(&config).unwrap_err();

        assert!(error.to_string().contains("start_regex cannot be empty"));
    }
}
