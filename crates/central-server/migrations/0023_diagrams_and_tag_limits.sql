-- Planos interactivos (sinopticos) y limites por sensor.
--
-- `definition_json` guarda el lienzo y sus elementos como un documento: el central no interpreta
-- los tipos de elemento, asi que agregar uno nuevo en la web no exige migrar la base.
CREATE TABLE IF NOT EXISTS diagrams (
    id BIGSERIAL PRIMARY KEY,
    site_id BIGINT NOT NULL REFERENCES sites(id),
    name TEXT NOT NULL,
    definition_json JSONB NOT NULL,
    background_mime TEXT NULL,
    background_data BYTEA NULL,
    -- Sube con cada cambio (incluido el fondo). Evita que dos personas editando el mismo plano se
    -- pisen, y sirve de cache-buster de la imagen.
    version BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (site_id, name)
);

-- Tabla propia y no `tags.metadata_json`: esa columna viaja en la config firmada del edge, y
-- cambiar un limite visual haria que el edge detectara una config nueva.
--
-- CASCADE, a diferencia del resto del esquema: un limite es un atributo del tag, no historial.
CREATE TABLE IF NOT EXISTS tag_limits (
    tag_id BIGINT PRIMARY KEY REFERENCES tags(id) ON DELETE CASCADE,
    alarm_low DOUBLE PRECISION NULL,
    warn_low DOUBLE PRECISION NULL,
    warn_high DOUBLE PRECISION NULL,
    alarm_high DOUBLE PRECISION NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
