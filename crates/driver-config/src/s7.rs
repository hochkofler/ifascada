//! Direcciones S7: `area:offset:type[|valid=area:offset:type=value]`.
//!
//! - area: `v` (S7-200 SMART V memory, read as DB1), `db<N>`, `m`, `i`, `q`
//! - offset: byte offset, or `byte.bit` for `bool`
//! - type: `bool`, `u8`, `i16`, `u16`, `i32`, `u32`, `f32` (big-endian)

use domain::error::DomainError;

pub const AREA_I: u8 = 0x81;
pub const AREA_Q: u8 = 0x82;
pub const AREA_M: u8 = 0x83;
pub const AREA_DB: u8 = 0x84;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct S7Area {
    pub code: u8,
    pub db: u16,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum S7Type {
    Bool(u8),
    U8,
    I16,
    U16,
    I32,
    U32,
    F32,
}

impl S7Type {
    pub fn width(self) -> u32 {
        match self {
            S7Type::Bool(_) | S7Type::U8 => 1,
            S7Type::I16 | S7Type::U16 => 2,
            S7Type::I32 | S7Type::U32 | S7Type::F32 => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct S7Point {
    pub area: S7Area,
    pub offset: u32,
    pub ty: S7Type,
}

#[derive(Debug, Clone, PartialEq)]
pub struct S7Tag {
    pub point: S7Point,
    pub valid_if: Option<(S7Point, i64)>,
}

pub fn parse_point(source: &str) -> Result<S7Point, DomainError> {
    let err = |why: &str| {
        DomainError::ConfigurationError(format!(
            "invalid s7 source '{}': {} (expected area:offset:type)",
            source, why
        ))
    };
    let parts: Vec<&str> = source.trim().split(':').collect();
    if parts.len() != 3 {
        return Err(err("wrong number of fields"));
    }
    let area_raw = parts[0].trim().to_ascii_lowercase();
    let area = match area_raw.as_str() {
        "v" => S7Area { code: AREA_DB, db: 1 },
        "m" => S7Area { code: AREA_M, db: 0 },
        "i" | "e" => S7Area { code: AREA_I, db: 0 },
        "q" | "a" => S7Area { code: AREA_Q, db: 0 },
        other => match other.strip_prefix("db").and_then(|n| n.parse::<u16>().ok()) {
            Some(db) if db > 0 => S7Area { code: AREA_DB, db },
            _ => return Err(err("unknown area")),
        },
    };
    let ty_raw = parts[2].trim().to_ascii_lowercase();
    let (offset, ty) = if ty_raw == "bool" {
        let (byte, bit) = parts[1]
            .split_once('.')
            .ok_or_else(|| err("bool needs byte.bit offset"))?;
        let byte = byte.trim().parse::<u32>().map_err(|_| err("bad byte offset"))?;
        let bit = bit.trim().parse::<u8>().map_err(|_| err("bad bit"))?;
        if bit > 7 {
            return Err(err("bit must be 0..7"));
        }
        (byte, S7Type::Bool(bit))
    } else {
        let offset = parts[1].trim().parse::<u32>().map_err(|_| err("bad byte offset"))?;
        let ty = match ty_raw.as_str() {
            "u8" | "byte" => S7Type::U8,
            "i16" | "int" => S7Type::I16,
            "u16" | "word" => S7Type::U16,
            "i32" | "dint" => S7Type::I32,
            "u32" | "dword" => S7Type::U32,
            "f32" | "real" => S7Type::F32,
            _ => return Err(err("unknown type")),
        };
        (offset, ty)
    };
    Ok(S7Point { area, offset, ty })
}

pub fn parse_tag(source: &str) -> Result<S7Tag, DomainError> {
    let mut parts = source.split('|');
    let point = parse_point(parts.next().unwrap_or_default())?;
    let mut valid_if = None;
    for extra in parts {
        let extra = extra.trim();
        let cond = extra.strip_prefix("valid=").ok_or_else(|| {
            DomainError::ConfigurationError(format!("invalid s7 source option '{}'", extra))
        })?;
        let (p, expected) = cond.rsplit_once('=').ok_or_else(|| {
            DomainError::ConfigurationError(format!("s7 valid= needs point=value, got '{}'", cond))
        })?;
        let expected = expected.trim().parse::<i64>().map_err(|_| {
            DomainError::ConfigurationError(format!("s7 valid= value must be an integer, got '{}'", expected))
        })?;
        valid_if = Some((parse_point(p)?, expected));
    }
    Ok(S7Tag { point, valid_if })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn s7_con_condicion() {
        assert!(parse_tag("v:8036:f32|valid=v:8336:i16=1").is_ok());
    }

    #[test]
    fn s7_area_invalida() {
        assert!(parse_tag("x:1:f32").is_err());
    }

    #[test]
    fn parses_v_memory_as_db1() {
        let p = parse_point("v:8036:f32").unwrap();
        assert_eq!(p.area, S7Area { code: AREA_DB, db: 1 });
        assert_eq!(p.offset, 8036);
        assert_eq!(p.ty, S7Type::F32);
    }

    #[test]
    fn parses_db_bool_and_other_areas() {
        assert_eq!(parse_point("db3:88.1:bool").unwrap().ty, S7Type::Bool(1));
        assert_eq!(parse_point("db3:88.1:bool").unwrap().area.db, 3);
        assert_eq!(parse_point("m:10:u16").unwrap().area.code, AREA_M);
        assert!(parse_point("v:88.9:bool").is_err());
        assert!(parse_point("v:88:bool").is_err());
        assert!(parse_point("x:1:u8").is_err());
        assert!(parse_point("v:1").is_err());
    }

    #[test]
    fn parses_validity_gate() {
        let t = parse_tag("v:8036:f32|valid=v:8336:i16=1").unwrap();
        assert_eq!(t.valid_if, Some((parse_point("v:8336:i16").unwrap(), 1)));
        assert!(parse_tag("v:8036:f32|foo=1").is_err());
        assert!(parse_tag("v:8036:f32|valid=v:8336:i16").is_err());
    }
}
