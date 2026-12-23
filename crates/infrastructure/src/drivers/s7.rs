//! Siemens S7 (ISO-on-TCP, port 102) read-only driver.
//!
//! Speaks the minimal subset of S7comm needed to poll memory: COTP connect, S7 setup
//! communication and ReadVar. Writes are always rejected: S7-200 SMART CPUs have no
//! write protection over the network, so this driver never sends WriteVar.
//!
//! Tag source format: `area:offset:type[|valid=area:offset:type=value]`
//! - area: `v` (S7-200 SMART V memory, read as DB1), `db<N>`, `m`, `i`, `q`
//! - offset: byte offset, or `byte.bit` for `bool`
//! - type: `bool`, `u8`, `i16`, `u16`, `i32`, `u32`, `f32` (big-endian)
//! - `valid=...`: optional gate; the value is reported bad unless that point reads `value`
//!   (e.g. a temperature that is only meaningful while its status word equals 1).

use application::runtime::DriverFactory;
use async_trait::async_trait;
use domain::connection::Connection;
use domain::driver::{ConnectionState, DriverConnection};
use domain::error::DomainError;
use domain::id::TagId;
use domain::tag::TagValue;
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{Duration, timeout};

#[derive(Debug, Clone, Deserialize)]
struct S7Config {
    host: String,
    #[serde(default = "default_port")]
    port: u16,
    #[serde(default)]
    rack: u8,
    #[serde(default = "default_slot")]
    slot: u8,
    /// `op` (HMI-style, default) or `pg` (programming device). OP avoids clashing with an
    /// engineering tool connected as PG.
    #[serde(default = "default_connection_type")]
    connection_type: String,
    tag_map: HashMap<String, String>,
    #[serde(default = "default_connect_timeout_ms")]
    connect_timeout_ms: u64,
    #[serde(default = "default_request_timeout_ms")]
    request_timeout_ms: u64,
    /// Points closer than this many bytes are read in the same request.
    #[serde(default = "default_max_gap_bytes")]
    max_gap_bytes: u32,
}

fn default_port() -> u16 {
    102
}
fn default_slot() -> u8 {
    1
}
fn default_connection_type() -> String {
    "op".to_string()
}
fn default_connect_timeout_ms() -> u64 {
    2_000
}
fn default_request_timeout_ms() -> u64 {
    1_500
}
fn default_max_gap_bytes() -> u32 {
    64
}

const AREA_I: u8 = 0x81;
const AREA_Q: u8 = 0x82;
const AREA_M: u8 = 0x83;
const AREA_DB: u8 = 0x84;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct S7Area {
    code: u8,
    db: u16,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum S7Type {
    Bool(u8),
    U8,
    I16,
    U16,
    I32,
    U32,
    F32,
}

impl S7Type {
    fn width(self) -> u32 {
        match self {
            S7Type::Bool(_) | S7Type::U8 => 1,
            S7Type::I16 | S7Type::U16 => 2,
            S7Type::I32 | S7Type::U32 | S7Type::F32 => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct S7Point {
    area: S7Area,
    offset: u32,
    ty: S7Type,
}

#[derive(Debug, Clone, PartialEq)]
struct S7Tag {
    point: S7Point,
    valid_if: Option<(S7Point, i64)>,
}

fn parse_point(source: &str) -> Result<S7Point, DomainError> {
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

fn parse_tag(source: &str) -> Result<S7Tag, DomainError> {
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

fn decode(ty: S7Type, b: &[u8]) -> Result<TagValue, DomainError> {
    let need = ty.width() as usize;
    if b.len() < need {
        return Err(DomainError::DriverError("s7 response shorter than expected".to_string()));
    }
    Ok(match ty {
        S7Type::Bool(bit) => TagValue::Boolean(b[0] & (1 << bit) != 0),
        S7Type::U8 => TagValue::Integer(b[0] as i64),
        S7Type::I16 => TagValue::Integer(i16::from_be_bytes([b[0], b[1]]) as i64),
        S7Type::U16 => TagValue::Integer(u16::from_be_bytes([b[0], b[1]]) as i64),
        S7Type::I32 => TagValue::Integer(i32::from_be_bytes([b[0], b[1], b[2], b[3]]) as i64),
        S7Type::U32 => TagValue::Integer(u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as i64),
        S7Type::F32 => {
            let f = f32::from_be_bytes([b[0], b[1], b[2], b[3]]);
            if !f.is_finite() {
                return Err(DomainError::DriverError("s7 real is not finite".to_string()));
            }
            // Round through the decimal representation so 25.8f32 is reported as 25.8, not 25.799999.
            TagValue::Float(f.to_string().parse::<f64>().unwrap_or(f as f64))
        }
    })
}

/// A contiguous byte range to read in one request.
#[derive(Debug, Clone, PartialEq)]
struct ReadRange {
    area: S7Area,
    start: u32,
    len: u32,
}

/// Groups points per area into ranges, merging neighbours closer than `max_gap` and
/// splitting anything larger than `max_len`.
fn plan_reads(points: &[S7Point], max_gap: u32, max_len: u32) -> Vec<ReadRange> {
    let mut by_area: BTreeMap<S7Area, Vec<(u32, u32)>> = BTreeMap::new();
    for p in points {
        by_area.entry(p.area).or_default().push((p.offset, p.offset + p.ty.width()));
    }
    let mut out = Vec::new();
    for (area, mut spans) in by_area {
        spans.sort_unstable();
        let mut merged: Vec<(u32, u32)> = Vec::new();
        for (s, e) in spans {
            match merged.last_mut() {
                Some(last) if s <= last.1 + max_gap && e - last.0 <= max_len => last.1 = last.1.max(e),
                _ => merged.push((s, e)),
            }
        }
        for (s, e) in merged {
            out.push(ReadRange { area, start: s, len: e - s });
        }
    }
    out
}

fn remote_tsap(connection_type: &str, rack: u8, slot: u8) -> Result<u16, DomainError> {
    let kind: u16 = match connection_type.trim().to_ascii_lowercase().as_str() {
        "pg" => 1,
        "op" => 2,
        other => {
            return Err(DomainError::ConfigurationError(format!(
                "unknown s7 connection_type '{}' (expected op or pg)",
                other
            )));
        }
    };
    Ok((kind << 8) | (rack as u16 * 0x20 + slot as u16))
}

fn tpkt(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 4);
    out.extend_from_slice(&[0x03, 0x00]);
    out.extend_from_slice(&((payload.len() + 4) as u16).to_be_bytes());
    out.extend_from_slice(payload);
    out
}

fn cotp_connect_request(remote_tsap: u16) -> Vec<u8> {
    let mut p = vec![
        0x11, 0xE0, 0x00, 0x00, 0x00, 0x01, 0x00, // CR, dst ref, src ref, class 0
        0xC0, 0x01, 0x0A, // TPDU size 1024
        0xC1, 0x02, 0x01, 0x00, // calling TSAP
        0xC2, 0x02, // called TSAP
    ];
    p.extend_from_slice(&remote_tsap.to_be_bytes());
    tpkt(&p)
}

fn s7_job(pdu_ref: u16, param: &[u8]) -> Vec<u8> {
    let mut p = vec![0x02, 0xF0, 0x80, 0x32, 0x01, 0x00, 0x00];
    p.extend_from_slice(&pdu_ref.to_be_bytes());
    p.extend_from_slice(&(param.len() as u16).to_be_bytes());
    p.extend_from_slice(&[0x00, 0x00]);
    p.extend_from_slice(param);
    tpkt(&p)
}

fn setup_request() -> Vec<u8> {
    // Max AmQ calling/called = 1, requested PDU 480.
    s7_job(0, &[0xF0, 0x00, 0x00, 0x01, 0x00, 0x01, 0x01, 0xE0])
}

fn read_request(pdu_ref: u16, r: &ReadRange) -> Vec<u8> {
    let mut param = vec![0x04, 0x01, 0x12, 0x0A, 0x10, 0x02];
    param.extend_from_slice(&(r.len as u16).to_be_bytes());
    param.extend_from_slice(&r.area.db.to_be_bytes());
    param.push(r.area.code);
    let bit_addr = r.start * 8;
    param.extend_from_slice(&bit_addr.to_be_bytes()[1..]);
    s7_job(pdu_ref, &param)
}

/// Extracts the data bytes of a single-item ReadVar ack (TPKT included).
fn parse_read_response(frame: &[u8], expected_len: u32) -> Result<Vec<u8>, DomainError> {
    let bad = |why: String| DomainError::DriverError(format!("s7 read failed: {}", why));
    // TPKT(4) + COTP DT(3) + S7 ack header(12)
    if frame.len() < 19 || frame[7] != 0x32 || frame[8] != 0x03 {
        return Err(bad("unexpected response header".to_string()));
    }
    let (err_class, err_code) = (frame[17], frame[18]);
    if err_class != 0 || err_code != 0 {
        return Err(bad(format!("error class 0x{:02x} code 0x{:02x}", err_class, err_code)));
    }
    let param_len = u16::from_be_bytes([frame[13], frame[14]]) as usize;
    let data = frame
        .get(19 + param_len..)
        .ok_or_else(|| bad("truncated response".to_string()))?;
    if data.len() < 4 {
        return Err(bad("truncated data item".to_string()));
    }
    if data[0] != 0xFF {
        let why = match data[0] {
            0x03 => "access denied",
            0x05 => "address out of range",
            0x06 => "invalid data type",
            0x0A => "object does not exist",
            _ => "item error",
        };
        return Err(bad(format!("{} (0x{:02x})", why, data[0])));
    }
    let bytes = &data[4..];
    if (bytes.len() as u32) < expected_len {
        return Err(bad("short data item".to_string()));
    }
    Ok(bytes[..expected_len as usize].to_vec())
}

struct S7Session {
    stream: TcpStream,
    pdu_size: u16,
    pdu_ref: u16,
}

async fn recv_tpkt(stream: &mut TcpStream) -> std::io::Result<Vec<u8>> {
    let mut head = [0u8; 4];
    stream.read_exact(&mut head).await?;
    let size = u16::from_be_bytes([head[2], head[3]]) as usize;
    if size < 4 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "bad TPKT length"));
    }
    let mut frame = head.to_vec();
    frame.resize(size, 0);
    stream.read_exact(&mut frame[4..]).await?;
    Ok(frame)
}

async fn exchange(stream: &mut TcpStream, req: &[u8], ms: u64) -> Result<Vec<u8>, DomainError> {
    let io = async {
        stream.write_all(req).await?;
        recv_tpkt(stream).await
    };
    timeout(Duration::from_millis(ms.max(1)), io)
        .await
        .map_err(|_| DomainError::DriverError("s7 request timeout".to_string()))?
        .map_err(|e| DomainError::DriverError(format!("s7 io error: {}", e)))
}

pub struct S7Driver {
    state: ConnectionState,
    cfg: Option<S7Config>,
    tags: HashMap<TagId, S7Tag>,
    session: Option<S7Session>,
    init_error: Option<String>,
}

impl S7Driver {
    fn from_connection(connection: &Connection) -> Self {
        let parsed = serde_json::from_value::<S7Config>(connection.config.transport.clone())
            .map_err(|e| format!("invalid S7 transport config: {}", e))
            .and_then(|cfg| {
                remote_tsap(&cfg.connection_type, cfg.rack, cfg.slot).map_err(|e| e.to_string())?;
                let mut tags = HashMap::new();
                for (tag_id, source) in &cfg.tag_map {
                    tags.insert(TagId::new(tag_id), parse_tag(source).map_err(|e| e.to_string())?);
                }
                Ok((cfg, tags))
            });
        match parsed {
            Ok((cfg, tags)) => Self {
                state: ConnectionState::Disconnected,
                cfg: Some(cfg),
                tags,
                session: None,
                init_error: None,
            },
            Err(e) => Self {
                state: ConnectionState::Disconnected,
                cfg: None,
                tags: HashMap::new(),
                session: None,
                init_error: Some(e),
            },
        }
    }

    fn cfg(&self) -> Result<&S7Config, DomainError> {
        self.cfg
            .as_ref()
            .ok_or_else(|| DomainError::ConfigurationError("s7 config unavailable".to_string()))
    }
}

#[async_trait]
impl DriverConnection for S7Driver {
    async fn connect(&mut self) -> Result<(), DomainError> {
        if let Some(msg) = &self.init_error {
            self.state = ConnectionState::Failed;
            return Err(DomainError::ConfigurationError(msg.clone()));
        }
        let cfg = self.cfg()?.clone();
        self.state = ConnectionState::Connecting;

        let addr = format!("{}:{}", cfg.host, cfg.port);
        let mut stream = timeout(
            Duration::from_millis(cfg.connect_timeout_ms.max(1)),
            TcpStream::connect(&addr),
        )
        .await
        .map_err(|_| DomainError::DriverError("s7 connect timeout".to_string()))?
        .map_err(|e| DomainError::DriverError(format!("s7 connect failed: {}", e)))?;
        let _ = stream.set_nodelay(true);

        let tsap = remote_tsap(&cfg.connection_type, cfg.rack, cfg.slot)?;
        let cc = exchange(&mut stream, &cotp_connect_request(tsap), cfg.connect_timeout_ms).await?;
        if cc.len() < 6 || cc[5] != 0xD0 {
            self.state = ConnectionState::Failed;
            return Err(DomainError::DriverError(format!(
                "s7 COTP connection refused (rack {} slot {} type {})",
                cfg.rack, cfg.slot, cfg.connection_type
            )));
        }
        let setup = exchange(&mut stream, &setup_request(), cfg.connect_timeout_ms).await?;
        if setup.len() < 27 || setup[8] != 0x03 || setup[17] != 0 || setup[18] != 0 {
            self.state = ConnectionState::Failed;
            return Err(DomainError::DriverError("s7 setup communication refused".to_string()));
        }
        let pdu_size = u16::from_be_bytes([setup[25], setup[26]]).max(64);

        self.session = Some(S7Session { stream, pdu_size, pdu_ref: 1 });
        self.state = ConnectionState::Connected;
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<(), DomainError> {
        self.session = None;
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
            return Err(DomainError::DriverError("s7 not connected".to_string()));
        }
        let cfg = self.cfg()?.clone();
        let session = self
            .session
            .as_mut()
            .ok_or_else(|| DomainError::DriverError("s7 session missing".to_string()))?;

        let mut points: Vec<S7Point> = Vec::new();
        for t in self.tags.values() {
            points.push(t.point);
            if let Some((p, _)) = t.valid_if {
                points.push(p);
            }
        }
        // ReadVar ack overhead: 12 header + 2 param + 4 item header.
        let max_len = (session.pdu_size as u32).saturating_sub(18).max(1);
        let plan = plan_reads(&points, cfg.max_gap_bytes, max_len);

        let mut blocks: Vec<(ReadRange, Vec<u8>)> = Vec::with_capacity(plan.len());
        for range in plan {
            session.pdu_ref = session.pdu_ref.wrapping_add(1).max(1);
            let req = read_request(session.pdu_ref, &range);
            let frame = match exchange(&mut session.stream, &req, cfg.request_timeout_ms).await {
                Ok(f) => f,
                Err(e) => {
                    // Transport broken: let the runtime reconnect.
                    self.state = ConnectionState::Disconnected;
                    return Err(e);
                }
            };
            let bytes = parse_read_response(&frame, range.len)?;
            blocks.push((range, bytes));
        }

        let lookup = |p: &S7Point| -> Result<TagValue, DomainError> {
            let (range, bytes) = blocks
                .iter()
                .find(|(r, _)| {
                    r.area == p.area && p.offset >= r.start && p.offset + p.ty.width() <= r.start + r.len
                })
                .ok_or_else(|| DomainError::DriverError("s7 point not covered by read plan".to_string()))?;
            decode(p.ty, &bytes[(p.offset - range.start) as usize..])
        };

        let mut out = Vec::with_capacity(self.tags.len());
        for (tag_id, tag) in &self.tags {
            let value = match tag.valid_if {
                Some((gate, expected)) => match lookup(&gate) {
                    Ok(TagValue::Integer(v)) if v == expected => lookup(&tag.point),
                    Ok(TagValue::Boolean(b)) if (b as i64) == expected => lookup(&tag.point),
                    Ok(other) => Err(DomainError::DriverError(format!(
                        "s7 value not valid: gate reads {} (expected {})",
                        other, expected
                    ))),
                    Err(e) => Err(e),
                },
                None => lookup(&tag.point),
            };
            out.push((tag_id.clone(), value));
        }
        Ok(out)
    }

    async fn write(&mut self, tag_id: TagId, _value: TagValue) -> Result<(), DomainError> {
        Err(DomainError::DriverError(format!(
            "s7 driver is read-only; write to tag '{}' rejected",
            tag_id
        )))
    }
}

pub struct S7Factory;

impl DriverFactory for S7Factory {
    fn create(&self, connection: &Connection) -> Box<dyn DriverConnection> {
        Box::new(S7Driver::from_connection(connection))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn decodes_big_endian_values() {
        assert_eq!(decode(S7Type::F32, &[0x41, 0xCE, 0x66, 0x66]).unwrap(), TagValue::Float(25.8));
        assert_eq!(decode(S7Type::I16, &[0x80, 0x00]).unwrap(), TagValue::Integer(-32768));
        assert_eq!(decode(S7Type::U16, &[0x80, 0x00]).unwrap(), TagValue::Integer(32768));
        assert_eq!(decode(S7Type::I32, &[0x00, 0x00, 0x01, 0xD7]).unwrap(), TagValue::Integer(471));
        assert_eq!(decode(S7Type::Bool(1), &[0b10]).unwrap(), TagValue::Boolean(true));
        assert!(decode(S7Type::F32, &[0x7F, 0xC0, 0x00, 0x00]).is_err());
        assert!(decode(S7Type::I16, &[0x00]).is_err());
    }

    #[test]
    fn plans_merged_and_split_ranges() {
        let pts = [
            parse_point("v:8036:f32").unwrap(),
            parse_point("v:8156:f32").unwrap(),
            parse_point("v:8336:i16").unwrap(),
            parse_point("v:12700:i16").unwrap(),
            parse_point("m:0:u8").unwrap(),
        ];
        // 8040..8156 is a 116-byte gap: merged with max_gap 120; 8160..8336 (176) is not.
        let plan = plan_reads(&pts, 120, 222);
        assert_eq!(
            plan,
            vec![
                ReadRange { area: S7Area { code: AREA_M, db: 0 }, start: 0, len: 1 },
                ReadRange { area: S7Area { code: AREA_DB, db: 1 }, start: 8036, len: 124 },
                ReadRange { area: S7Area { code: AREA_DB, db: 1 }, start: 8336, len: 2 },
                ReadRange { area: S7Area { code: AREA_DB, db: 1 }, start: 12700, len: 2 },
            ]
        );
    }

    #[test]
    fn tsap_follows_connection_type() {
        assert_eq!(remote_tsap("op", 0, 1).unwrap(), 0x0201);
        assert_eq!(remote_tsap("PG", 0, 2).unwrap(), 0x0102);
        assert!(remote_tsap("x", 0, 1).is_err());
    }

    #[test]
    fn read_request_matches_wire_format() {
        let r = ReadRange { area: S7Area { code: AREA_DB, db: 1 }, start: 8000, len: 32 };
        let req = read_request(2, &r);
        assert_eq!(
            req,
            vec![
                0x03, 0x00, 0x00, 0x1F, 0x02, 0xF0, 0x80, 0x32, 0x01, 0x00, 0x00, 0x00, 0x02, 0x00, 0x0E, 0x00,
                0x00, 0x04, 0x01, 0x12, 0x0A, 0x10, 0x02, 0x00, 0x20, 0x00, 0x01, 0x84, 0x00, 0xFA, 0x00,
            ]
        );
    }

    #[test]
    fn parses_read_ack_and_item_errors() {
        let ok = [
            0x03, 0x00, 0x00, 0x1B, 0x02, 0xF0, 0x80, 0x32, 0x03, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00,
            0x06, 0x00, 0x00, 0x04, 0x01, 0xFF, 0x04, 0x00, 0x10, 0x41, 0xCE,
        ];
        assert_eq!(parse_read_response(&ok, 2).unwrap(), vec![0x41, 0xCE]);
        let mut denied = ok;
        denied[21] = 0x05;
        assert!(parse_read_response(&denied, 2).unwrap_err().to_string().contains("out of range"));
    }

    #[tokio::test]
    async fn write_is_always_rejected() {
        let conn = Connection::new(
            domain::id::ConnectionId::new("plc"),
            "plc".to_string(),
            domain::DriverType::new("S7").unwrap(),
            serde_json::json!({"host": "127.0.0.1", "tag_map": {"t": "v:8036:f32"}}),
        );
        let mut d = S7Driver::from_connection(&conn);
        assert!(d.write(TagId::new("t"), TagValue::Float(1.0)).await.is_err());
    }
}
