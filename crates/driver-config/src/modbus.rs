//! Direcciones Modbus: `area:address:encoding[:word_order][:scale[:offset]]`.

use domain::error::DomainError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModbusArea {
    Holding,
    Input,
    Coil,
    DiscreteInput,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModbusEncoding {
    U16,
    I16,
    U32,
    U32Le,
    I32,
    I32Le,
    F32,
    F32Le,
    Bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ModbusPoint {
    pub area: ModbusArea,
    pub address: u16,
    pub encoding: ModbusEncoding,
    pub scale: f64,
    pub offset: f64,
}

impl ModbusPoint {
    pub fn parse(source: &str) -> Result<Self, DomainError> {
        let parts: Vec<&str> = source.split(':').collect();
        if parts.len() < 3 || parts.len() > 6 {
            return Err(DomainError::ConfigurationError(format!(
                "invalid modbus source '{}', expected area:address:encoding[:word_order][:scale[:offset]]",
                source
            )));
        }

        let area = match parts[0].trim().to_ascii_lowercase().as_str() {
            "hr" | "holding" => ModbusArea::Holding,
            "ir" | "input" => ModbusArea::Input,
            "coil" => ModbusArea::Coil,
            "di" | "discrete" => ModbusArea::DiscreteInput,
            other => {
                return Err(DomainError::ConfigurationError(format!(
                    "unsupported modbus area '{}'",
                    other
                )));
            }
        };

        let address = parts[1].trim().parse::<u16>().map_err(|_| {
            DomainError::ConfigurationError(format!("invalid modbus address '{}'", parts[1]))
        })?;

        let mut encoding = match parts[2].trim().to_ascii_lowercase().as_str() {
            "u16" | "uint16" => ModbusEncoding::U16,
            "i16" | "int16" => ModbusEncoding::I16,
            "u32" | "uint32" => ModbusEncoding::U32,
            "u32le" | "u32_le" | "u32-le" => ModbusEncoding::U32Le,
            "i32" | "int32" => ModbusEncoding::I32,
            "i32le" | "i32_le" | "i32-le" => ModbusEncoding::I32Le,
            "f32" | "float32" => ModbusEncoding::F32,
            "f32le" | "f32_le" | "f32-le" => ModbusEncoding::F32Le,
            "bool" => ModbusEncoding::Bool,
            other => {
                return Err(DomainError::ConfigurationError(format!(
                    "unsupported modbus encoding '{}'",
                    other
                )));
            }
        };

        // Backward compatible formats:
        // - area:address:encoding[:scale[:offset]]
        // New format:
        // - area:address:encoding:word_order[:scale[:offset]]
        let mut idx = 3usize;
        if parts.len() > idx {
            let maybe_word_order = parts[idx].trim().to_ascii_lowercase();
            let has_word_order = matches!(
                maybe_word_order.as_str(),
                "high_first"
                    | "highfirst"
                    | "hf"
                    | "big"
                    | "be"
                    | "low_first"
                    | "lowfirst"
                    | "lf"
                    | "little"
                    | "le"
            );
            if has_word_order {
                encoding = apply_word_order(encoding, maybe_word_order.as_str())?;
                idx += 1;
            }
        }

        let scale = if parts.len() > idx {
            parts[idx].trim().parse::<f64>().map_err(|_| {
                DomainError::ConfigurationError(format!("invalid modbus scale '{}'", parts[idx]))
            })?
        } else {
            1.0
        };
        let offset = if parts.len() > idx + 1 {
            parts[idx + 1].trim().parse::<f64>().map_err(|_| {
                DomainError::ConfigurationError(format!("invalid modbus offset '{}'", parts[idx + 1]))
            })?
        } else {
            0.0
        };

        match area {
            ModbusArea::Holding | ModbusArea::Input => match encoding {
                ModbusEncoding::U16
                | ModbusEncoding::I16
                | ModbusEncoding::U32
                | ModbusEncoding::U32Le
                | ModbusEncoding::I32
                | ModbusEncoding::I32Le
                | ModbusEncoding::F32 => {}
                | ModbusEncoding::F32Le => {}
                _ => {
                    return Err(DomainError::ConfigurationError(
                        "register areas only support u16/i16/u32/i32/f32 encoding".to_string(),
                    ));
                }
            },
            ModbusArea::Coil | ModbusArea::DiscreteInput => {
                if encoding != ModbusEncoding::Bool {
                    return Err(DomainError::ConfigurationError(
                        "coil/discrete areas only support bool encoding".to_string(),
                    ));
                }
                if scale != 1.0 || offset != 0.0 {
                    return Err(DomainError::ConfigurationError(
                        "coil/discrete areas do not support scale/offset".to_string(),
                    ));
                }
            }
        }
        if (matches!(
            encoding,
            ModbusEncoding::U16
                | ModbusEncoding::I16
                | ModbusEncoding::U32
                | ModbusEncoding::I32
                | ModbusEncoding::F32
        ))
            && scale == 0.0
        {
            return Err(DomainError::ConfigurationError(
                "modbus scale cannot be 0".to_string(),
            ));
        }

        Ok(Self {
            area,
            address,
            encoding,
            scale,
            offset,
        })
    }

    pub fn width(&self) -> u16 {
        match self.encoding {
            ModbusEncoding::U32
            | ModbusEncoding::U32Le
            | ModbusEncoding::I32
            | ModbusEncoding::I32Le
            | ModbusEncoding::F32
            | ModbusEncoding::F32Le => 2,
            _ => 1,
        }
    }
}

fn apply_word_order(
    encoding: ModbusEncoding,
    word_order: &str,
) -> Result<ModbusEncoding, DomainError> {
    let low_first = matches!(
        word_order,
        "low_first" | "lowfirst" | "lf" | "little" | "le"
    );
    let high_first = matches!(
        word_order,
        "high_first" | "highfirst" | "hf" | "big" | "be"
    );
    if !low_first && !high_first {
        return Err(DomainError::ConfigurationError(format!(
            "unsupported modbus word_order '{}'",
            word_order
        )));
    }

    let normalized = match (encoding, low_first) {
        (ModbusEncoding::U32, true) => ModbusEncoding::U32Le,
        (ModbusEncoding::U32Le, false) => ModbusEncoding::U32,
        (ModbusEncoding::I32, true) => ModbusEncoding::I32Le,
        (ModbusEncoding::I32Le, false) => ModbusEncoding::I32,
        (ModbusEncoding::F32, true) => ModbusEncoding::F32Le,
        (ModbusEncoding::F32Le, false) => ModbusEncoding::F32,
        (other, _) => other,
    };

    if matches!(
        normalized,
        ModbusEncoding::U16 | ModbusEncoding::I16 | ModbusEncoding::Bool
    ) {
        return Err(DomainError::ConfigurationError(
            "word_order only applies to 32-bit encodings (u32/i32/f32)".to_string(),
        ));
    }
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modbus_con_escala() {
        assert!(ModbusPoint::parse("hr:100:i16:0.1").is_ok());
    }

    #[test]
    fn modbus_incompleto() {
        assert!(ModbusPoint::parse("hr:100").is_err());
    }

    #[test]
    fn test_parse_modbus_point_hr_u16() {
        let p = ModbusPoint::parse("hr:10:u16").unwrap();
        assert_eq!(p.area, ModbusArea::Holding);
        assert_eq!(p.address, 10);
        assert_eq!(p.encoding, ModbusEncoding::U16);
        assert_eq!(p.scale, 1.0);
        assert_eq!(p.offset, 0.0);
    }

    #[test]
    fn test_parse_modbus_point_coil_bool() {
        let p = ModbusPoint::parse("coil:7:bool").unwrap();
        assert_eq!(p.area, ModbusArea::Coil);
        assert_eq!(p.address, 7);
        assert_eq!(p.encoding, ModbusEncoding::Bool);
        assert_eq!(p.scale, 1.0);
        assert_eq!(p.offset, 0.0);
    }

    #[test]
    fn test_parse_modbus_point_rejects_invalid_combo() {
        let err = ModbusPoint::parse("hr:1:bool").expect_err("must reject hr bool");
        match err {
            DomainError::ConfigurationError(msg) => {
                assert!(msg.contains("register areas only support"))
            }
            other => panic!("unexpected error: {:?}", other),
        }
    }

    #[test]
    fn test_parse_modbus_point_supports_i16_u32_f32() {
        assert!(ModbusPoint::parse("hr:1:i16").is_ok());
        assert!(ModbusPoint::parse("hr:1:u32").is_ok());
        assert!(ModbusPoint::parse("hr:1:uint32").is_ok());
        assert!(ModbusPoint::parse("hr:1:u32le").is_ok());
        assert!(ModbusPoint::parse("hr:1:i32").is_ok());
        assert!(ModbusPoint::parse("hr:1:int32").is_ok());
        assert!(ModbusPoint::parse("hr:1:i32le").is_ok());
        assert!(ModbusPoint::parse("hr:1:f32").is_ok());
        assert!(ModbusPoint::parse("hr:1:float32").is_ok());
        assert!(ModbusPoint::parse("hr:1:f32le").is_ok());
    }

    #[test]
    fn test_parse_modbus_point_word_order_high_low() {
        let p_hf = ModbusPoint::parse("hr:8:u32:high_first").unwrap();
        assert_eq!(p_hf.encoding, ModbusEncoding::U32);

        let p_lf = ModbusPoint::parse("hr:8:u32:low_first").unwrap();
        assert_eq!(p_lf.encoding, ModbusEncoding::U32Le);

        let p_i32_lf = ModbusPoint::parse("hr:9:i32:low_first").unwrap();
        assert_eq!(p_i32_lf.encoding, ModbusEncoding::I32Le);

        let p_f32_lf = ModbusPoint::parse("hr:10:f32:lf").unwrap();
        assert_eq!(p_f32_lf.encoding, ModbusEncoding::F32Le);
    }

    #[test]
    fn test_parse_modbus_point_word_order_with_scale_offset() {
        let p = ModbusPoint::parse("hr:8:u32:high_first:0.1:0").unwrap();
        assert_eq!(p.encoding, ModbusEncoding::U32);
        assert!((p.scale - 0.1).abs() < 1e-9);
        assert!((p.offset - 0.0).abs() < 1e-9);
    }

    #[test]
    fn test_parse_modbus_point_rejects_word_order_for_u16() {
        let err = ModbusPoint::parse("hr:1:u16:low_first").expect_err("must reject word order on u16");
        match err {
            DomainError::ConfigurationError(msg) => assert!(msg.contains("word_order only applies")),
            other => panic!("unexpected error: {:?}", other),
        }
    }

    #[test]
    fn test_parse_modbus_point_with_scale_and_offset() {
        let p = ModbusPoint::parse("hr:100:u16:0.1:-5").unwrap();
        assert_eq!(p.area, ModbusArea::Holding);
        assert_eq!(p.address, 100);
        assert_eq!(p.encoding, ModbusEncoding::U16);
        assert!((p.scale - 0.1).abs() < 1e-9);
        assert!((p.offset + 5.0).abs() < 1e-9);
    }

    #[test]
    fn test_parse_modbus_point_rejects_scale_on_bool() {
        let err = ModbusPoint::parse("coil:1:bool:2.0").expect_err("must reject bool scaling");
        match err {
            DomainError::ConfigurationError(msg) => assert!(msg.contains("do not support scale/offset")),
            other => panic!("unexpected error: {:?}", other),
        }
    }
}
