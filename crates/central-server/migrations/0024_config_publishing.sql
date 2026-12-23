-- Modulo de configuracion: las tablas del catalogo pasan a ser el borrador y el edge recibe la
-- ultima version publicada. Reaplicable.

ALTER TABLE connections ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE devices     ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS edge_config_versions (
    id BIGSERIAL PRIMARY KEY,
    edge_id BIGINT NOT NULL REFERENCES edges(id),
    version INT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('baseline','publish','rollback')),
    source_version INT,
    payload_json TEXT NOT NULL,          -- TEXT, no JSONB: el hash se calcula sobre los bytes exactos
    config_hash TEXT NOT NULL,
    author TEXT NOT NULL,
    comment TEXT,
    restart_request_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (edge_id, version)
);

-- Copia del catalogo al publicar: el payload no guarda nombres de equipos, canonicos ni lo
-- desactivado, y volver a una version restaura tambien el borrador.
ALTER TABLE edge_config_versions ADD COLUMN IF NOT EXISTS catalog_json JSONB;

CREATE TABLE IF NOT EXISTS config_audit_events (
    id BIGSERIAL PRIMARY KEY,
    ts TIMESTAMPTZ NOT NULL DEFAULT now(),
    edge_id BIGINT NOT NULL REFERENCES edges(id),
    operator TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_kind TEXT NOT NULL,
    entity_code TEXT NOT NULL,
    before_json JSONB,
    after_json JSONB
);

CREATE INDEX IF NOT EXISTS idx_config_audit_edge_ts ON config_audit_events (edge_id, ts DESC);
