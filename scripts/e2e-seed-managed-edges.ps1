<#
.SYNOPSIS
  Comprueba que recargar seeds o /catalogo no pise los edges configurados desde el panel.

.DESCRIPTION
  Levanta una base desechable propia (contenedor y red "ifascada-seedtest", datos en tmpfs, sin
  puertos publicados), corre docker/db-seed.sh con la misma imagen y montajes que el servicio
  db-seed de compose, y borra lo que creo al terminar. No usa CENTRAL_PG_DSN ni toca otros
  contenedores. Requiere Docker. Sale con codigo 1 si algo falla.

.EXAMPLE
  .\scripts\e2e-seed-managed-edges.ps1
#>
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$db = "ifascada-seedtest"
$net = "ifascada-seedtest-net"
$runner = "ifascada-seedtest-run"
$work = Join-Path ([IO.Path]::GetTempPath()) "ifascada-seedtest-$PID"
$script:fallas = 0

function Invoke-Docker {
    # Docker y psql escriben avisos por stderr: el resultado se decide por el codigo de salida.
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try { $out = & docker @args 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $prev }
    return ($out -join "`n")
}

function Invoke-Sql([string]$Database, [string]$Sql) {
    $out = $Sql | docker exec -i $db psql -U postgres -d $Database -v ON_ERROR_STOP=1 -q -tA -f -
    if ($LASTEXITCODE -ne 0) { throw "SQL fallo en ${Database}: $Sql" }
    return ($out -join "`n").Trim()
}

function Get-SeedArgs([string]$Database, [string]$SeedProfile, [string]$Force, [string]$CatalogDir) {
    $a = @("--name", $runner, "--network", $net,
        "-e", "PG_DSN=host=$db port=5432 user=postgres dbname=$Database sslmode=disable",
        "-e", "SEED_PROFILE=$SeedProfile", "-e", "SEED_OVERWRITE_MANAGED=$Force",
        "-v", "$repo\crates\central-server\migrations:/migrations:ro",
        "-v", "$repo\docker\db-seed.sh:/scripts/db-seed.sh:ro")
    if ($CatalogDir) { $a += @("-v", "${CatalogDir}:/catalogo:ro") }
    return $a + @("postgres:16-alpine", "/bin/sh", "/scripts/db-seed.sh")
}

function Invoke-Seed([string]$Database, [string]$SeedProfile, [string]$Force = "0", [string]$CatalogDir = "") {
    $seedArgs = Get-SeedArgs $Database $SeedProfile $Force $CatalogDir
    $script:salida = Invoke-Docker run --rm @seedArgs
    $script:codigo = $LASTEXITCODE
}

function Assert([bool]$Condicion, [string]$Texto) {
    if ($Condicion) { Write-Host "  OK    $Texto" -ForegroundColor Green }
    else { Write-Host "  FALLA $Texto" -ForegroundColor Red; $script:fallas++ }
}

function Get-Snapshot([string]$Database, [string]$Edge) {
    return Invoke-Sql $Database @"
SELECT 'edge ' || (to_jsonb(e) - 'id')::text FROM edges e WHERE edge_code = '$Edge'
UNION ALL SELECT 'conn ' || to_jsonb(c)::text FROM connections c JOIN edges e ON e.id = c.edge_id WHERE e.edge_code = '$Edge'
UNION ALL SELECT 'dev ' || to_jsonb(d)::text FROM devices d JOIN edges e ON e.id = d.edge_id WHERE e.edge_code = '$Edge'
UNION ALL SELECT 'tag ' || to_jsonb(t)::text FROM tags t JOIN devices d ON d.id = t.device_id JOIN edges e ON e.id = d.edge_id WHERE e.edge_code = '$Edge'
ORDER BY 1;
"@
}

# Cambios como los haria el panel: renombrar todo y agregar un tag (con nombre que 0004 borra).
function Edit-Edge([string]$Database, [string]$Edge) {
    Invoke-Sql $Database @"
UPDATE edges SET name = 'PANEL', cell_id = NULL, metadata_json = '{"panel":true}' WHERE edge_code = '$Edge';
UPDATE connections c SET name = 'PANEL', metadata_json = '{"panel":true}' FROM edges e WHERE e.id = c.edge_id AND e.edge_code = '$Edge';
UPDATE devices d SET name = 'PANEL', metadata_json = '{"panel":true}' FROM edges e WHERE e.id = d.edge_id AND e.edge_code = '$Edge';
UPDATE tags t SET name = 'PANEL', metadata_json = '{"panel":true}' FROM devices d JOIN edges e ON e.id = d.edge_id WHERE d.id = t.device_id AND e.edge_code = '$Edge';
INSERT INTO tags (device_id, tag_code, name, value_type, source, tag_code_canonical, display_name)
SELECT d.id, 'tag_scale_sim_raw', 'PANEL', 'string', 'x', 'PLTA.PANEL.UN01.DEV' || d.id || '.RAW.PV', 'PANEL'
FROM devices d JOIN edges e ON e.id = d.edge_id WHERE e.edge_code = '$Edge' ORDER BY d.id LIMIT 1;
"@ | Out-Null
}

function Set-Managed([string]$Database, [string]$Edge) {
    Invoke-Sql $Database ("INSERT INTO edge_config_versions (edge_id, version, kind, payload_json, config_hash, author) " +
        "SELECT id, 1, 'baseline', '{}', 'x', 'test' FROM edges WHERE edge_code = '$Edge';") | Out-Null
}

function Remove-DeviceAndConnection([string]$Database, [string]$Edge, [string]$Connection) {
    Invoke-Sql $Database @"
DELETE FROM tags t USING devices d, connections c, edges e WHERE t.device_id = d.id AND d.connection_id = c.id AND c.edge_id = e.id AND e.edge_code = '$Edge' AND c.connection_code = '$Connection';
DELETE FROM devices d USING connections c, edges e WHERE d.connection_id = c.id AND c.edge_id = e.id AND e.edge_code = '$Edge' AND c.connection_code = '$Connection';
DELETE FROM connections c USING edges e WHERE c.edge_id = e.id AND e.edge_code = '$Edge' AND c.connection_code = '$Connection';
"@ | Out-Null
}

function Test-SinRestos([string]$Database) {
    $n = Invoke-Sql $Database ("SELECT (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'ifascada_seed%') + " +
        "(SELECT count(*) FROM pg_proc WHERE proname LIKE 'ifascada_seed%') + " +
        "(SELECT count(*) FROM pg_class WHERE relname LIKE 'ifascada_seed%');")
    Assert ($n -eq "0") "no quedan triggers, funcion ni tabla auxiliar"
}

if (Invoke-Docker ps -a -q --filter "name=^$db") { throw "Ya existe un contenedor $db*: borrarlo a mano si es de una corrida anterior." }
$creado = $false
try {
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    Invoke-Docker network create $net | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "No se pudo crear la red $net." }
    $creado = $true
    Invoke-Docker run -d --name $db --network $net -e POSTGRES_HOST_AUTH_METHOD=trust --tmpfs /var/lib/postgresql/data timescale/timescaledb:latest-pg16 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "No se pudo levantar $db." }
    $listo = $false
    foreach ($i in 1..60) {
        # Por TCP: durante la inicializacion el server temporal solo escucha en el socket.
        Invoke-Docker exec $db pg_isready -h 127.0.0.1 -U postgres | Out-Null
        if ($LASTEXITCODE -eq 0) { $listo = $true; break }
        Start-Sleep -Seconds 2
    }
    if (-not $listo) { throw "La base de prueba no arranco." }

    # perfil, edges gestionados, edge sin versiones, conexion a borrar en el primer gestionado
    $casos = @(
        @{ p = "minimal"; managed = @("edge-com-01"); libre = "edge-modbus-01"; conn = "conn_printer_u220_1" },
        @{ p = "sim20"; managed = @("edge-01", "edge-pack-1"); libre = "edge-pack-2"; conn = "" },
        @{ p = "full"; managed = @("edge-01"); libre = "edge-pack-1"; conn = "conn_modbus_rtu_com10_1" }
    )
    foreach ($c in $casos) {
        $base = "seed_$($c.p)"
        Write-Host "== Perfil $($c.p)" -ForegroundColor Cyan
        Invoke-Sql postgres "CREATE DATABASE $base;" | Out-Null
        Invoke-Seed $base $c.p
        Assert ($codigo -eq 0) "carga inicial"
        foreach ($e in $c.managed) { Edit-Edge $base $e; Set-Managed $base $e }
        if ($c.conn) { Remove-DeviceAndConnection $base $c.managed[0] $c.conn }
        Invoke-Sql $base "DELETE FROM tags t USING devices d, edges e WHERE t.device_id = d.id AND d.edge_id = e.id AND e.edge_code = '$($c.libre)';" | Out-Null
        $antes = @{}; foreach ($e in $c.managed) { $antes[$e] = Get-Snapshot $base $e }
        foreach ($vuelta in 1, 2) {
            Invoke-Seed $base $c.p
            Assert ($codigo -eq 0) "recarga $vuelta termina bien"
            foreach ($e in $c.managed) {
                Assert ((Get-Snapshot $base $e) -ceq $antes[$e]) "recarga ${vuelta}: $e (gestionado) intacto"
                Assert ($salida -match "OMITIDO: el edge $e ") "recarga ${vuelta}: avisa que omitio $e"
            }
        }
        Assert ($salida -notmatch "OMITIDO: el edge $($c.libre) ") "no dice omitido $($c.libre)"
        $n = Invoke-Sql $base "SELECT count(*) FROM tags t JOIN devices d ON d.id = t.device_id JOIN edges e ON e.id = d.edge_id WHERE e.edge_code = '$($c.libre)';"
        Assert ([int]$n -gt 0) "$($c.libre) (sin versiones) se volvio a cargar ($n tags)"
        Test-SinRestos $base
    }

    Write-Host "== /catalogo exportado" -ForegroundColor Cyan
    Invoke-Sql postgres "CREATE DATABASE cat;" | Out-Null
    Invoke-Seed cat minimal
    $catDir = Join-Path $work "catalogo"
    & (Join-Path $repo "scripts\export-edge-catalog.ps1") -EdgeCode edge-com-01, edge-modbus-01 `
        -OutFile (Join-Path $catDir "10-dos-edges.sql") -Container $db -Database cat | Out-Null
    foreach ($e in "edge-com-01", "edge-modbus-01") { Edit-Edge cat $e }
    Set-Managed cat edge-com-01
    Remove-DeviceAndConnection cat edge-com-01 conn_printer_u220_1
    Invoke-Sql cat "DELETE FROM tags WHERE tag_code = 'tag_modbus_rtu_70_status';" | Out-Null
    $antes = Get-Snapshot cat edge-com-01
    foreach ($vuelta in 1, 2) {
        Invoke-Seed cat none "0" $catDir
        Assert ($codigo -eq 0) "catalogo, corrida $vuelta"
        Assert ((Get-Snapshot cat edge-com-01) -ceq $antes) "corrida ${vuelta}: edge-com-01 (gestionado) intacto"
    }
    Write-Host (($salida -split "`n" | Select-String "OMITIDO|SEED_OVERWRITE") -join "`n")
    Assert ($salida -match "OMITIDO: el edge edge-com-01 ") "avisa que omitio edge-com-01"
    $r = Invoke-Sql cat ("SELECT e.name || '/' || (SELECT count(*) FROM tags WHERE tag_code = 'tag_modbus_rtu_70_status') " +
        "FROM edges e WHERE edge_code = 'edge-modbus-01';")
    Assert ($r -eq "Edge Serial COM/1" -or $r -eq "Edge Modbus RTU/1") "edge-modbus-01 (sin versiones) actualizado y tag repuesto: $r"
    Test-SinRestos cat

    Write-Host "== Un archivo falla" -ForegroundColor Cyan
    [IO.File]::WriteAllText((Join-Path $catDir "99-mal.sql"), "SELECT * FROM no_existe;`n")
    Invoke-Seed cat none "0" $catDir
    Assert ($codigo -ne 0) "la carga sale con error (codigo $codigo)"
    Assert ($salida -match "no_existe") "muestra el error de SQL"
    Assert ((Get-Snapshot cat edge-com-01) -ceq $antes) "edge-com-01 intacto"
    Test-SinRestos cat

    Write-Host "== Corrida interrumpida y panel simultaneo" -ForegroundColor Cyan
    [IO.File]::WriteAllText((Join-Path $catDir "99-mal.sql"), "SELECT pg_sleep(60);`n")
    $seedArgs = Get-SeedArgs cat none "0" $catDir
    Invoke-Docker run -d @seedArgs | Out-Null
    foreach ($i in 1..30) {
        if ((Invoke-Sql cat "SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(60)%' AND pid <> pg_backend_pid();") -eq "1") { break }
        Start-Sleep -Seconds 1
    }
    Invoke-Sql cat "UPDATE edges SET name = 'PANEL durante la carga' WHERE edge_code = 'edge-com-01';" | Out-Null
    Assert ((Get-Snapshot cat edge-com-01) -match "PANEL durante la carga") "una sesion sin la marca escribe durante la carga"
    Invoke-Docker kill $runner | Out-Null
    Invoke-Docker rm -f $runner | Out-Null
    Invoke-Sql cat "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(60)%' AND pid <> pg_backend_pid();" | Out-Null
    Invoke-Sql cat "UPDATE edges SET name = 'PANEL tras el corte' WHERE edge_code = 'edge-com-01';" | Out-Null
    $antes = Get-Snapshot cat edge-com-01
    Assert ($antes -match "PANEL tras el corte") "lo que quede tras el corte no afecta al panel"
    Remove-Item (Join-Path $catDir "99-mal.sql")
    Invoke-Seed cat none "0" $catDir
    Assert ($codigo -eq 0) "la corrida siguiente termina bien"
    Assert ((Get-Snapshot cat edge-com-01) -ceq $antes) "edge-com-01 intacto"
    Test-SinRestos cat

    Write-Host "== SEED_OVERWRITE_MANAGED=1" -ForegroundColor Cyan
    Invoke-Seed cat none "1" $catDir
    Assert ($codigo -eq 0) "carga forzada"
    Assert ((Get-Snapshot cat edge-com-01) -match "Edge Serial COM") "edge-com-01 pisado por el catalogo"
    Assert ($salida -match "SEED_OVERWRITE_MANAGED=1") "avisa que se forzo"
    Test-SinRestos cat
} finally {
    if ($creado) {
        Invoke-Docker rm -f $runner | Out-Null
        Invoke-Docker rm -f $db | Out-Null
        Invoke-Docker network rm $net | Out-Null
    }
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

Write-Host ""
if ($script:fallas -gt 0) { Write-Host "$($script:fallas) comprobaciones fallaron." -ForegroundColor Red; exit 1 }
Write-Host "Todas las comprobaciones pasaron."
