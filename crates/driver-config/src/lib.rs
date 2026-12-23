//! Gramatica y parametros de configuracion de los drivers, sin E/S.
//!
//! El agente la usa para construir los drivers y el central para validar con las mismas reglas.
//! Lectura, escritura y agrupacion por lotes viven en `infrastructure`.

pub mod modbus;
pub mod s7;
pub mod serial;
pub mod tag;
