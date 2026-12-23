#!/bin/sh
set -eu

run_sql() {
  file="$1"
  echo "Applying ${file} ..."
  psql "${PG_DSN}" -v ON_ERROR_STOP=1 -f "${file}"
}

for file in \
  /migrations/0001_core_postgres.sql \
  /migrations/0003_tag_naming_governance.sql \
  /migrations/0005_fix_tag_naming_constraint_regex.sql \
  /migrations/0006_context_hierarchy.sql \
  /migrations/0009_operational_events.sql \
  /migrations/0010_connection_domain_state.sql \
  /migrations/0011_device_domain_state.sql \
  /migrations/0012_edges_metadata_json.sql \
  /migrations/0016_telemetry_received_at.sql \
  /migrations/0020_edge_control_command.sql \
  /migrations/0021_mark_action_executions_obsolete.sql \
  /migrations/0023_diagrams_and_tag_limits.sql \
  /migrations/0024_config_publishing.sql; do
  run_sql "${file}"
done

if [ "$(psql "${PG_DSN}" -tA -c "SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'timescaledb');" | tr -d '\r')" = "t" ]; then
  run_sql /migrations/0002_timescale_historian.sql
else
  echo "Skipping /migrations/0002_timescale_historian.sql (timescaledb extension not available)."
fi

case "${SEED_PROFILE}" in
  none)
    # Instalacion nueva de planta: solo esquema, sin el catalogo de prueba. El catalogo real
    # (edges, conexiones, equipos, tags) se carga despues desde la web o con un .sql propio.
    seed_files=""
    ;;
  minimal)
    seed_files="/migrations/0015_dev_seed_minimal_three_edges.sql /migrations/0017_printer_device_command_and_negative_trigger.sql"
    ;;
  sim20)
    seed_files="/migrations/0004_dev_seed_minimal_catalog.sql /migrations/0007_dev_seed_context_hierarchy.sql /migrations/0008_dev_seed_sim20_multi_area.sql"
    ;;
  full)
    seed_files="/migrations/0004_dev_seed_minimal_catalog.sql /migrations/0007_dev_seed_context_hierarchy.sql /migrations/0008_dev_seed_sim20_multi_area.sql /migrations/0013_scale_manual_config_in_catalog.sql /migrations/0014_dev_seed_modbus_rtu_com10_multi_slave.sql /migrations/0017_printer_device_command_and_negative_trigger.sql"
    ;;
  *)
    echo "Invalid SEED_PROFILE=${SEED_PROFILE}. Use none|minimal|sim20|full."
    exit 1
    ;;
esac

# Un edge con versiones en edge_config_versions se configura desde el panel: el catalogo en la
# base es su borrador y los seeds / .sql de /catalogo no pueden insertarlo, cambiarlo ni borrarlo.
# Mientras se cargan, unos triggers descartan esas filas, solo en las sesiones marcadas con
# ifascada.seed (central y panel no la tienen, asi que un resto de una corrida cortada es inocuo).
# SEED_OVERWRITE_MANAGED=1 los pisa igual.
guard_drop() {
  psql "${PG_DSN}" -q -v ON_ERROR_STOP=1 <<'SQL'
SET client_min_messages = warning;
DROP TRIGGER IF EXISTS ifascada_seed_guard ON edges;
DROP TRIGGER IF EXISTS ifascada_seed_guard ON connections;
DROP TRIGGER IF EXISTS ifascada_seed_guard ON devices;
DROP TRIGGER IF EXISTS ifascada_seed_guard ON tags;
DROP FUNCTION IF EXISTS ifascada_seed_guard();
DROP TABLE IF EXISTS ifascada_seed_skipped;
SQL
}

guard_create() {
  psql "${PG_DSN}" -q -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE ifascada_seed_skipped (edge_id BIGINT PRIMARY KEY);

CREATE FUNCTION ifascada_seed_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  filas jsonb[] := '{}';
  fila jsonb;
  gestionado bigint;
BEGIN
  IF current_setting('ifascada.seed', true) = 'on' THEN
    IF TG_OP <> 'INSERT' THEN filas := filas || to_jsonb(OLD); END IF;
    IF TG_OP <> 'DELETE' THEN filas := filas || to_jsonb(NEW); END IF;
    FOREACH fila IN ARRAY filas LOOP
      SELECT e.id INTO gestionado FROM edges e
      WHERE EXISTS (SELECT 1 FROM edge_config_versions v WHERE v.edge_id = e.id)
        AND CASE TG_TABLE_NAME
              -- Tambien por (sitio, codigo): en un INSERT ... ON CONFLICT el id todavia es otro.
              WHEN 'edges' THEN e.id = (fila->>'id')::bigint
                OR (e.site_id = (fila->>'site_id')::bigint AND e.edge_code = fila->>'edge_code')
              WHEN 'tags' THEN e.id = (SELECT d.edge_id FROM devices d WHERE d.id = (fila->>'device_id')::bigint)
              ELSE e.id = (fila->>'edge_id')::bigint
            END
      LIMIT 1;
      IF FOUND THEN
        INSERT INTO ifascada_seed_skipped VALUES (gestionado) ON CONFLICT DO NOTHING;
        RETURN NULL;
      END IF;
    END LOOP;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER ifascada_seed_guard BEFORE INSERT OR UPDATE OR DELETE ON edges
  FOR EACH ROW EXECUTE FUNCTION ifascada_seed_guard();
CREATE TRIGGER ifascada_seed_guard BEFORE INSERT OR UPDATE OR DELETE ON connections
  FOR EACH ROW EXECUTE FUNCTION ifascada_seed_guard();
CREATE TRIGGER ifascada_seed_guard BEFORE INSERT OR UPDATE OR DELETE ON devices
  FOR EACH ROW EXECUTE FUNCTION ifascada_seed_guard();
CREATE TRIGGER ifascada_seed_guard BEFORE INSERT OR UPDATE OR DELETE ON tags
  FOR EACH ROW EXECUTE FUNCTION ifascada_seed_guard();
SQL
}

# Informa lo omitido y quita los triggers. Corre tambien si un archivo falla.
guard_finish() {
  skipped="$(psql "${PG_DSN}" -tA -v ON_ERROR_STOP=1 -c "SELECT format('OMITIDO: el edge %s (sitio %s) se configura desde el panel; no se cargo nada sobre el, sus conexiones, equipos ni tags.', e.edge_code, s.code) FROM ifascada_seed_skipped k JOIN edges e ON e.id = k.edge_id JOIN sites s ON s.id = e.site_id ORDER BY s.code, e.edge_code")" \
    || echo "AVISO: no se pudo leer la lista de edges omitidos."
  if [ -n "${skipped}" ]; then
    echo "${skipped}"
    echo "Para pisarlos igual (se pierde lo editado en el panel): SEED_OVERWRITE_MANAGED=1"
  fi
  guard_drop || echo "AVISO: no se pudieron quitar los triggers ifascada_seed_guard; no afectan al central y la proxima carga los quita."
}

run_catalog_sql() {
  file="$1"
  echo "Applying ${file} ..."
  psql "${PG_DSN}" -v ON_ERROR_STOP=1 -c "SET ifascada.seed = 'on'" -f "${file}"
}

guard_drop
if [ "${SEED_OVERWRITE_MANAGED:-0}" = "1" ]; then
  echo "AVISO: SEED_OVERWRITE_MANAGED=1, la carga pisa tambien los edges configurados desde el panel."
else
  trap guard_finish EXIT
  trap 'exit 1' HUP INT TERM
  guard_create
fi

for file in ${seed_files}; do
  run_catalog_sql "${file}"
done

# Catalogo propio de la instalacion (paquete offline): cada .sql de /catalogo, en orden
# alfabetico. Solo existe si el compose monta la carpeta; los .sql los genera
# scripts/export-edge-catalog.ps1 y son reaplicables (sin tocar los edges gestionados desde el panel).
if [ -d /catalogo ]; then
  for file in $(find /catalogo -maxdepth 1 -type f -name '*.sql' | sort); do
    run_catalog_sql "${file}"
  done
fi

if [ "${SEED_OVERWRITE_MANAGED:-0}" != "1" ]; then
  trap - EXIT
  guard_finish
fi

echo "Done. Seed profile: ${SEED_PROFILE}"
