<#
.SYNOPSIS
  Exporta el catalogo de uno o mas edges (sitio, edge, conexiones, equipos, tags) a un .sql
  portable, para llevarlo a otra base -- por ejemplo, una instalacion aislada.

.DESCRIPTION
  Sirve para llevar a otra instalacion un catalogo ya probado. Genera un archivo que NO depende
  de los ids de origen: cada fila se ubica por sus codigos (site.code, edge_code,
  connection_code, device_code, tag_code). Al reaplicarlo, lo que ya existe se actualiza
  (ON CONFLICT DO UPDATE) y nada se borra.

  Un edge con versiones en edge_config_versions se configura desde el panel: docker/db-seed.sh
  lo omite (lo informa) salvo SEED_OVERWRITE_MANAGED=1. Aplicar el .sql a mano con psql NO tiene
  esa proteccion y pisa lo editado en el panel. Lo que se exporta son las tablas del catalogo
  (el borrador), incluidos cambios que todavia no se hayan publicado.

  No exporta la jerarquia de contexto (edges.cell_id queda en NULL) ni historial.

.EXAMPLE
  .\scripts\export-edge-catalog.ps1 -EdgeCode th-mp01 -OutFile .\dist\catalogo-th-mp01.sql
#>
param(
    [Parameter(Mandatory = $true)]
    [string[]]$EdgeCode,
    [Parameter(Mandatory = $true)]
    [string]$OutFile,
    [string]$Container = "ifascada-timescaledb",
    [string]$Database = "rustscada",
    [string]$DbUser = "postgres"
)

$ErrorActionPreference = "Stop"

# Un solo SELECT arma todo el texto en Postgres con format(%L): el quoting lo hace la base, no
# este script, asi que comillas, saltos de linea o JSON raro en los nombres no rompen nada.
$sql = @'
WITH sel AS (
    SELECT e.*, s.code AS site_code
    FROM edges e JOIN sites s ON s.id = e.site_id
    WHERE e.edge_code = ANY (string_to_array(:'edges', ','))
),
site_sql AS (
    SELECT string_agg(format(
        'INSERT INTO sites (code, name, timezone) VALUES (%L, %L, %L)'
        ' ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, timezone = EXCLUDED.timezone;',
        s.code, s.name, s.timezone), E'\n' ORDER BY s.code) AS t
    FROM sites s WHERE s.id IN (SELECT site_id FROM sel)
),
edge_sql AS (
    SELECT string_agg(format(
        'INSERT INTO edges (site_id, edge_code, name, metadata_json)'
        ' SELECT id, %L, %L, %L::jsonb FROM sites WHERE code = %L'
        ' ON CONFLICT (site_id, edge_code) DO UPDATE SET name = EXCLUDED.name,'
        ' metadata_json = EXCLUDED.metadata_json, updated_at = now();',
        e.edge_code, e.name, e.metadata_json::text, e.site_code), E'\n' ORDER BY e.edge_code) AS t
    FROM sel e
),
conn_sql AS (
    SELECT string_agg(format(
        'INSERT INTO connections (edge_id, connection_code, name, driver_type, metadata_json)'
        ' SELECT e.id, %L, %L, %L, %L::jsonb FROM edges e JOIN sites s ON s.id = e.site_id'
        ' WHERE s.code = %L AND e.edge_code = %L'
        ' ON CONFLICT (edge_id, connection_code) DO UPDATE SET name = EXCLUDED.name,'
        ' driver_type = EXCLUDED.driver_type, metadata_json = EXCLUDED.metadata_json, updated_at = now();',
        c.connection_code, c.name, c.driver_type, c.metadata_json::text, e.site_code, e.edge_code),
        E'\n' ORDER BY e.edge_code, c.connection_code) AS t
    FROM connections c JOIN sel e ON e.id = c.edge_id
),
dev_sql AS (
    SELECT string_agg(format(
        'INSERT INTO devices (edge_id, device_code, name, driver_type, metadata_json, connection_id)'
        ' SELECT e.id, %L, %L, %L, %L::jsonb,'
        ' (SELECT c.id FROM connections c WHERE c.edge_id = e.id AND c.connection_code = %L)'
        ' FROM edges e JOIN sites s ON s.id = e.site_id WHERE s.code = %L AND e.edge_code = %L'
        ' ON CONFLICT (edge_id, device_code) DO UPDATE SET name = EXCLUDED.name,'
        ' driver_type = EXCLUDED.driver_type, metadata_json = EXCLUDED.metadata_json,'
        ' connection_id = EXCLUDED.connection_id;',
        d.device_code, d.name, d.driver_type, d.metadata_json::text, c.connection_code,
        e.site_code, e.edge_code), E'\n' ORDER BY e.edge_code, d.device_code) AS t
    FROM devices d JOIN sel e ON e.id = d.edge_id
    LEFT JOIN connections c ON c.id = d.connection_id
),
tag_sql AS (
    SELECT string_agg(format(
        'INSERT INTO tags (device_id, tag_code, name, value_type, source, unit, metadata_json,'
        ' tag_code_canonical, display_name, aliases_json)'
        ' SELECT d.id, %L, %L, %L, %L, %L, %L::jsonb, %L, %L, %L::jsonb'
        ' FROM devices d JOIN edges e ON e.id = d.edge_id JOIN sites s ON s.id = e.site_id'
        ' WHERE s.code = %L AND e.edge_code = %L AND d.device_code = %L'
        ' ON CONFLICT (device_id, tag_code) DO UPDATE SET name = EXCLUDED.name,'
        ' value_type = EXCLUDED.value_type, source = EXCLUDED.source, unit = EXCLUDED.unit,'
        ' metadata_json = EXCLUDED.metadata_json, tag_code_canonical = EXCLUDED.tag_code_canonical,'
        ' display_name = EXCLUDED.display_name, aliases_json = EXCLUDED.aliases_json;',
        t.tag_code, t.name, t.value_type, t.source, t.unit, t.metadata_json::text,
        t.tag_code_canonical, t.display_name, t.aliases_json::text,
        e.site_code, e.edge_code, d.device_code), E'\n' ORDER BY e.edge_code, d.device_code, t.tag_code) AS t
    FROM tags t JOIN devices d ON d.id = t.device_id JOIN sel e ON e.id = d.edge_id
)
SELECT concat_ws(E'\n',
    'BEGIN;',
    '-- sitios', (SELECT t FROM site_sql),
    '-- edges', (SELECT t FROM edge_sql),
    '-- conexiones', (SELECT t FROM conn_sql),
    '-- equipos', (SELECT t FROM dev_sql),
    '-- tags', (SELECT t FROM tag_sql),
    'COMMIT;')
WHERE EXISTS (SELECT 1 FROM sel);
'@

$edgesArg = ($EdgeCode | ForEach-Object { $_.Trim() }) -join ","
$body = $sql | docker exec -i $Container psql -U $DbUser -d $Database -v ON_ERROR_STOP=1 -v "edges=$edgesArg" -tA -f -
if ($LASTEXITCODE -ne 0) { throw "La consulta de exportacion fallo (exit $LASTEXITCODE)." }
$text = ($body -join "`n").Trim()
if ([string]::IsNullOrWhiteSpace($text)) { throw "No se encontro ningun edge con codigo: $edgesArg" }

$counts = docker exec $Container psql -U $DbUser -d $Database -tA -c (
    "SELECT count(DISTINCT c.id), count(DISTINCT d.id), count(DISTINCT t.id) FROM edges e " +
    "LEFT JOIN connections c ON c.edge_id = e.id LEFT JOIN devices d ON d.edge_id = e.id " +
    "LEFT JOIN tags t ON t.device_id = d.id WHERE e.edge_code = ANY (string_to_array('$edgesArg', ','))")

$header = @(
    "-- Catalogo exportado de: $edgesArg",
    "-- Fecha: $((Get-Date).ToString('yyyy-MM-dd HH:mm'))",
    "-- Conexiones|equipos|tags: $counts",
    "-- Reaplicable: actualiza lo existente, no borra nada.",
    "-- Aplicar con db-seed.sh (carpeta catalogo/): omite los edges configurados desde el panel.",
    "-- A mano con psql NO hay esa proteccion: se pisa lo editado en el panel.",
    ""
) -join "`n"

$outDir = Split-Path -Parent ([IO.Path]::GetFullPath($OutFile))
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
# UTF-8 sin BOM y LF: psql dentro del contenedor lo lee tal cual.
[IO.File]::WriteAllText([IO.Path]::GetFullPath($OutFile), ($header + $text + "`n"), (New-Object Text.UTF8Encoding($false)))
Write-Host "Catalogo exportado a $OutFile (conexiones|equipos|tags: $counts)"
