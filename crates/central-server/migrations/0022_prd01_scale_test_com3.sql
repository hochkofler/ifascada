-- Balanza de prueba en el edge prd01 (DESKTOP-SJSGS4S), COM3.
--
-- Misma familia que CC-IN-BALA18-25 de lcc01: el equipo emite el prefijo K/K* antes del signo.
-- Patron de entrada: "K +  0.0000  g", "K*+  0.8136  g", "K*-  0.8141  g"
--
-- Diferencias deliberadas contra 0019_lcc01_bala18_25_com6.sql:
--   1. El terminador va como retorno de carro real (E'\r'), no como los dos caracteres
--      literales "\" y "r". En lcc01 quedo escapado de mas y nunca matchea: funciona solo
--      porque find_line_boundary() (crates/infrastructure/src/drivers/serial_ascii.rs) cae a
--      un fallback de \r\n / \n / \r cuando el terminador configurado no aparece.
--   2. Sin automatizaciones. Esta instalacion no imprime, asi que no lleva ni el buffer de
--      acumulacion ni el device.command de impresion: el buffer solo existia para alimentar
--      a la impresora. Los datos salen por la exportacion a Excel de la pantalla de Historico.
--
-- Esta migracion NO esta en la lista de docker/db-seed.sh: como 0019, es especifica de un
-- despliegue y se aplica a mano contra el central que corresponda.

INSERT INTO edges (site_id, edge_code, name, status, metadata_json)
SELECT s.id, 'prd01', 'Edge PRD01', 'unknown', '{}'::jsonb
FROM sites s
WHERE s.code = 'plant-a'
ON CONFLICT (site_id, edge_code) DO UPDATE
SET name = EXCLUDED.name;

-- Connection
INSERT INTO connections (edge_id, connection_code, name, driver_type, metadata_json)
SELECT
    e.id,
    'CC-IN-BALATEST-01',
    'CC-IN-BALATEST-01',
    'SerialAscii',
    jsonb_build_object(
        'transport', jsonb_build_object(
            'serial', jsonb_build_object(
                'port', 'COM3',
                'baud_rate', 9600,
                'data_bits', 8,
                'stop_bits', 1,
                'parity', 'N'
            )
        ),
        'frame', jsonb_build_object(
            'mode', 'line',
            'terminator', E'\r',
            'max_len', 128,
            'read_timeout_ms', 100
        ),
        'parser', jsonb_build_object(
            'regex', '^[[:space:]]*K\*?[[:space:]]*([+-])?[[:space:]]*([0-9]+(?:[.][0-9]+)?)[[:space:]]*([A-Za-z]+)[[:space:]]*$',
            'sign_group', 1,
            'value_group', 2,
            'unit_group', 3
        ),
        'timeouts', jsonb_build_object(
            'request_timeout_ms', 200,
            'reconnect_delay_ms', 1000,
            'max_retries', NULL
        )
    )
FROM edges e
JOIN sites s ON s.id = e.site_id
WHERE s.code = 'plant-a' AND e.edge_code = 'prd01'
ON CONFLICT (edge_id, connection_code) DO UPDATE
SET name = EXCLUDED.name,
    driver_type = EXCLUDED.driver_type,
    metadata_json = EXCLUDED.metadata_json,
    updated_at = NOW();

-- Device
INSERT INTO devices (edge_id, device_code, name, driver_type, metadata_json)
SELECT e.id, 'CC-IN-BALATEST-01', 'CC-IN-BALATEST-01', 'SerialAscii', '{}'::jsonb
FROM edges e
JOIN sites s ON s.id = e.site_id
WHERE s.code = 'plant-a' AND e.edge_code = 'prd01'
ON CONFLICT (edge_id, device_code) DO NOTHING;

-- Map device -> connection
UPDATE devices d
SET connection_id = c.id
FROM connections c
JOIN edges e ON e.id = c.edge_id
JOIN sites s ON s.id = e.site_id
WHERE s.code = 'plant-a'
  AND e.edge_code = 'prd01'
  AND d.edge_id = e.id
  AND d.device_code = 'CC-IN-BALATEST-01'
  AND c.connection_code = 'CC-IN-BALATEST-01';

-- Tag
INSERT INTO tags (
    device_id, tag_code, name, value_type, source, unit, metadata_json,
    tag_code_canonical, display_name, aliases_json
)
SELECT d.id,
       'tag_cc_in_balatest_01_weight',
       'Peso CC-IN-BALATEST-01',
       'string',
       'scale:compound',
       'g',
       jsonb_build_object(
           'update_mode', 'on_message',
           'pipeline', jsonb_build_object(
               'trim', true,
               'format', '{value} {unit}',
               'extract', 'scale:compound'
           )
       ),
       'IFA.PRD.TEST.BALATEST01.WEIGHT.PV',
       'Peso CC-IN-BALATEST-01',
       '[]'::jsonb
FROM devices d
JOIN edges e ON e.id = d.edge_id
JOIN sites s ON s.id = e.site_id
WHERE s.code = 'plant-a'
  AND e.edge_code = 'prd01'
  AND d.device_code = 'CC-IN-BALATEST-01'
ON CONFLICT (device_id, tag_code) DO UPDATE
SET source = EXCLUDED.source,
    value_type = EXCLUDED.value_type,
    unit = EXCLUDED.unit,
    metadata_json = EXCLUDED.metadata_json,
    tag_code_canonical = EXCLUDED.tag_code_canonical,
    display_name = EXCLUDED.display_name;
