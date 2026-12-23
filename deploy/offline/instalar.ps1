<#
.SYNOPSIS
  Instala (o actualiza) iFASCADA completo en una PC sin internet: central, web y edge.

.DESCRIPTION
  Corre desde la carpeta del paquete (el USB). Hace, en orden:
    1. Verifica el paquete contra SHA256SUMS.txt.
    2. Espera a que Docker este listo y carga las imagenes del .tar (nada se descarga).
    3. Copia el stack central a -InstallRoot y, si es la primera vez, genera .env con claves
       aleatorias. En una reinstalacion conserva el .env existente: cambiar las claves dejaria
       afuera a los edges ya instalados y la base existente.
    4. Levanta base, redis y mosquitto; aplica migraciones y el catalogo de catalogo\*.sql.
    5. Levanta central y web, y espera a que respondan.
    6. Instala cada edge de -EdgeCode como tarea programada al inicio (usuario SYSTEM).

  Reejecutarlo con un paquete nuevo es la forma de actualizar: los datos quedan en los
  volumenes de Docker y no se tocan. Tampoco los edges ya configurados desde el panel: la carga
  del catalogo los omite, salvo que se corra con $env:SEED_OVERWRITE_MANAGED = "1".

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\instalar.ps1 -EdgeCode th-mp01

.EXAMPLE
  # Solo central y web (el catalogo todavia no esta listo, o el edge va en otra PC):
  powershell -ExecutionPolicy Bypass -File .\instalar.ps1
#>
param(
    [string[]]$EdgeCode = @(),
    [string]$InstallRoot = "C:\ifascada\central",
    [ValidateSet("none", "minimal")]
    [string]$SeedProfile = "none",
    [int]$WebUiPort = 3001,
    [int]$CentralApiPort = 8088,
    [int]$MqttPort = 41883,
    [int]$PgPort = 45432,
    # Abre web, API y MQTT en el firewall de Windows (perfiles Privado y Dominio) para
    # operar desde otras PCs de la red local de planta. Sin red local, no hace falta.
    [switch]$AbrirFirewall,
    [switch]$SinVerificar
)

$ErrorActionPreference = "Stop"
$pkg = $PSScriptRoot

function Write-Paso([string]$Texto) { Write-Host ""; Write-Host "==> $Texto" -ForegroundColor Cyan }

function Invoke-DockerRaw {
    # Docker escribe progreso y avisos por stderr. En PowerShell 5.1, con ErrorActionPreference
    # Stop, cualquier linea de stderr de un ejecutable se vuelve excepcion en cuanto la salida
    # esta redirigida (por SSH, a un log, o con *> $null), aunque docker termine bien. El
    # resultado se decide SOLO por el codigo de salida.
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try { & docker @args | Out-Host } finally { $ErrorActionPreference = $prev }
    return $LASTEXITCODE
}

function Test-Docker {
    # Mismo criterio, descartando toda la salida: solo importa si docker termino bien.
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try { & docker @args *> $null } finally { $ErrorActionPreference = $prev }
    return ($LASTEXITCODE -eq 0)
}

function Invoke-Docker([string]$Mensaje) {
    # Se llama con los argumentos ya expandidos en $args.
    $code = Invoke-DockerRaw @args
    if ($code -ne 0) { throw "$Mensaje (docker exit $code)" }
}

function Assert-Admin {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw "Abrir PowerShell como Administrador y volver a correr el script."
    }
}

function Test-Paquete {
    $sums = Join-Path $pkg "SHA256SUMS.txt"
    if (-not (Test-Path $sums)) { throw "Falta SHA256SUMS.txt: el paquete esta incompleto." }
    $malos = @()
    foreach ($linea in Get-Content $sums) {
        if ($linea -notmatch '^([0-9a-f]{64})\s+\*?(.+)$') { continue }
        $esperado = $Matches[1]; $rel = $Matches[2].Trim()
        $ruta = Join-Path $pkg $rel
        if (-not (Test-Path -LiteralPath $ruta)) { $malos += "FALTA     $rel"; continue }
        Write-Host "  verificando $rel"
        $real = (Get-FileHash -LiteralPath $ruta -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($real -ne $esperado) { $malos += "CORRUPTO  $rel" }
    }
    if ($malos.Count -gt 0) {
        $malos | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
        throw "El paquete no coincide con SHA256SUMS.txt. Volver a copiarlo desde el original."
    }
}

function Wait-Docker {
    if (Test-Docker info) { return }
    $exe = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
    if (-not (Test-Path $exe)) {
        throw "Docker no esta instalado. Instalar primero lo de la carpeta prerequisitos (ver LEEME.md)."
    }
    Write-Host "  iniciando Docker Desktop..."
    Start-Process $exe | Out-Null
    $limite = (Get-Date).AddMinutes(5)
    while ((Get-Date) -lt $limite) {
        Start-Sleep -Seconds 5
        if (Test-Docker info) { return }
    }
    throw "Docker no respondio en 5 minutos. Abrir Docker Desktop a mano, aceptar la licencia y reintentar."
}

function New-Secreto {
    # Hex: sin caracteres que rompan el DSN de Postgres (=, espacios, comillas).
    $b = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    return -join ($b | ForEach-Object { $_.ToString("x2") })
}

function Read-EnvFile([string]$Path) {
    $h = @{}
    foreach ($l in Get-Content $Path) {
        if ($l -match '^\s*([A-Z0-9_]+)=(.*)$') { $h[$Matches[1]] = $Matches[2] }
    }
    return $h
}

function Write-EnvFile([string]$Path, [hashtable]$Valores, [string[]]$Orden) {
    $lineas = @("# Generado por instalar.ps1. Contiene las claves de esta instalacion: no compartir.")
    foreach ($k in $Orden) { $lineas += "$k=$($Valores[$k])" }
    [IO.File]::WriteAllText($Path, (($lineas -join "`n") + "`n"), (New-Object Text.UTF8Encoding($false)))
}

function Wait-Http([string]$Url, [int]$Segundos) {
    $limite = (Get-Date).AddSeconds($Segundos)
    while ((Get-Date) -lt $limite) {
        try {
            $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5
            if ($r.StatusCode -eq 200) { return $true }
        } catch { }
        Start-Sleep -Seconds 3
    }
    return $false
}

# ---------------------------------------------------------------------------------------------
Assert-Admin
$version = Get-Content (Join-Path $pkg "version.json") -Raw | ConvertFrom-Json
Write-Host "iFASCADA $($version.version) (commit $($version.git_commit), armado $($version.built_at))"

if (-not $SinVerificar) {
    Write-Paso "Verificando el paquete"
    Test-Paquete
}

Write-Paso "Esperando a Docker"
Wait-Docker

Write-Paso "Cargando imagenes"
$imagenes = @($version.images.PSObject.Properties | ForEach-Object { $_.Value })
$faltan = @($imagenes | Where-Object { -not (Test-Docker image inspect $_) })
if ($faltan.Count -gt 0) {
    Invoke-Docker "No se pudieron cargar las imagenes" load -i (Join-Path $pkg "central\imagenes\ifascada-imagenes.tar")
} else {
    Write-Host "  ya estaban cargadas"
}

Write-Paso "Copiando el stack central a $InstallRoot"
New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
foreach ($d in @("sql", "scripts", "config", "catalogo")) {
    $destino = Join-Path $InstallRoot $d
    if (Test-Path $destino) { Remove-Item -Recurse -Force $destino }
    Copy-Item -Recurse -Force (Join-Path $pkg "central\$d") $destino
}
Copy-Item -Force (Join-Path $pkg "central\docker-compose.yml") (Join-Path $InstallRoot "docker-compose.yml")
Copy-Item -Force (Join-Path $pkg "central\respaldar-base.ps1") (Join-Path $InstallRoot "respaldar-base.ps1")
Copy-Item -Force (Join-Path $pkg "version.json") (Join-Path $InstallRoot "version.json")

$envPath = Join-Path $InstallRoot ".env"
$orden = @("TIMESCALE_IMAGE", "REDIS_IMAGE", "MOSQUITTO_IMAGE", "SEED_IMAGE", "CENTRAL_IMAGE", "WEB_UI_IMAGE",
           "POSTGRES_PASSWORD", "EDGE_ENROLL_TOKEN", "EDGE_CONFIG_SECRET", "CENTRAL_CONFIG_EDIT_KEY",
           "WEB_UI_PORT", "CENTRAL_API_PORT", "MQTT_PORT", "PG_PORT", "SEED_PROFILE")
if (Test-Path $envPath) {
    Write-Host "  .env existente: se conservan claves y puertos"
    $cfg = Read-EnvFile $envPath
} else {
    Write-Host "  primera instalacion: generando claves nuevas en .env"
    $cfg = @{
        POSTGRES_PASSWORD = New-Secreto; EDGE_ENROLL_TOKEN = New-Secreto; EDGE_CONFIG_SECRET = New-Secreto
        WEB_UI_PORT = "$WebUiPort"; CENTRAL_API_PORT = "$CentralApiPort"; MQTT_PORT = "$MqttPort"; PG_PORT = "$PgPort"
    }
}
# Las imagenes siempre son las del paquete que se esta instalando: asi se actualiza.
$cfg["TIMESCALE_IMAGE"] = $version.images.timescaledb
$cfg["REDIS_IMAGE"] = $version.images.redis
$cfg["MOSQUITTO_IMAGE"] = $version.images.mosquitto
$cfg["SEED_IMAGE"] = $version.images.seed
$cfg["CENTRAL_IMAGE"] = $version.images.central
$cfg["WEB_UI_IMAGE"] = $version.images.web_ui
$cfg["SEED_PROFILE"] = $SeedProfile
Write-EnvFile $envPath $cfg $orden
# Solo administradores y SYSTEM leen las claves.
icacls $envPath /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" | Out-Null

Write-Paso "Verificando que los puertos esten libres"
# Docker publica en IPv6 (::) y otro programa puede tener el mismo puerto en IPv4 (0.0.0.0):
# ambos "escuchan" y nada falla, pero 127.0.0.1 llega al OTRO programa. Paso en DESKTOP-SJSGS4S
# con Movicon en el 8088: la API respondia "101" y el edge no podia leer su config.
$propios = @("com.docker.backend", "vpnkit", "wslrelay", "com.docker.proxy")
$choques = @()
foreach ($par in @(@("WEB_UI_PORT", "-WebUiPort"), @("CENTRAL_API_PORT", "-CentralApiPort"),
                   @("MQTT_PORT", "-MqttPort"), @("PG_PORT", "-PgPort"))) {
    $puerto = [int]$cfg[$par[0]]
    foreach ($c in @(Get-NetTCPConnection -LocalPort $puerto -State Listen -ErrorAction SilentlyContinue)) {
        $proc = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        if ($null -ne $proc -and $propios -notcontains $proc.Name) {
            $choques += "  puerto $puerto lo usa $($proc.Name) ($($proc.Path)): reinstalar con $($par[1]) <otro>"
        }
    }
}
if ($choques.Count -gt 0) {
    $choques | Select-Object -Unique | ForEach-Object { Write-Host $_ -ForegroundColor Red }
    throw "Hay puertos ocupados por otros programas. Si ya existia un .env, cambiar el puerto ahi."
}

Push-Location $InstallRoot
try {
    Write-Paso "Levantando base de datos, redis y mosquitto"
    Invoke-Docker "Fallo el arranque de la infraestructura" compose up -d timescaledb redis mosquitto

    Write-Paso "Aplicando migraciones y catalogo (perfil $SeedProfile)"
    try {
        Invoke-Docker "Fallo la carga de la base" compose --profile seed up --abort-on-container-exit --exit-code-from db-seed db-seed
    } finally {
        [void](Test-Docker compose --profile seed rm -f db-seed)
    }

    Write-Paso "Levantando central y web"
    Invoke-Docker "Fallo el arranque de central/web" compose up -d --force-recreate central-server web-ui
} finally {
    Pop-Location
}

$apiPort = $cfg["CENTRAL_API_PORT"]
$webPort = $cfg["WEB_UI_PORT"]
if (-not (Wait-Http "http://127.0.0.1:$apiPort/health/live" 120)) {
    throw "El central no respondio. Revisar: docker logs ifascada-central-server"
}
Write-Host "  central OK"
if (-not (Wait-Http "http://127.0.0.1:$webPort/" 60)) {
    throw "La web no respondio. Revisar: docker logs ifascada-web-ui"
}
Write-Host "  web OK"

if ($EdgeCode.Count -gt 0) {
    Write-Paso "Instalando edge(s): $($EdgeCode -join ', ')"
    $instalarEdge = Join-Path $pkg "edge\scripts\install-edge.ps1"
    $tareas = @()
    foreach ($code in $EdgeCode) {
        $site = (docker exec ifascada-timescaledb psql -U postgres -d rustscada -tA -c "SELECT s.code FROM edges e JOIN sites s ON s.id = e.site_id WHERE e.edge_code = '$($code.Replace("'", "''"))' LIMIT 1").Trim()
        if ([string]::IsNullOrWhiteSpace($site)) {
            throw "El edge '$code' no esta en el catalogo. Poner su .sql en catalogo\ (export-edge-catalog.ps1) y reinstalar."
        }
        # Con un solo edge se usan los nombres de siempre; con varios, cada uno su tarea y carpeta.
        $sufijo = ""
        if ($EdgeCode.Count -gt 1) { $sufijo = "-$code" }
        $tarea = "ifascada-edge$sufijo"
        & $instalarEdge -EdgeId $code -Site $site -CentralHost 127.0.0.1 `
            -MqttPort ([int]$cfg["MQTT_PORT"]) -CentralApiPort ([int]$apiPort) `
            -EnrollToken $cfg["EDGE_ENROLL_TOKEN"] -ConfigHmacSecret $cfg["EDGE_CONFIG_SECRET"] -ConfigKeyId "v1" `
            -InstallMode task -RunAsUser SYSTEM -TaskName $tarea -ServiceName $tarea `
            -InstallRoot "C:\Program Files\ifascada\edge$sufijo" -DataRoot "C:\ProgramData\ifascada\edge$sufijo"
        $tareas += $tarea
    }
    # install-edge.ps1 detiene TODOS los edge-agent al instalar: con varios edges, el primero
    # queda parado por la instalacion del segundo. Se arrancan todos al final.
    foreach ($t in $tareas) { Start-ScheduledTask -TaskName $t }
}

if ($AbrirFirewall) {
    Write-Paso "Abriendo puertos en el firewall (Privado y Dominio)"
    $regla = "ifascada stack (Private/Domain)"
    Get-NetFirewallRule -DisplayName $regla -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -DisplayName $regla -Direction Inbound -Action Allow -Protocol TCP `
        -LocalPort @($webPort, $apiPort, $cfg["MQTT_PORT"]) -Profile Private, Domain | Out-Null
}

Write-Host ""
Write-Host "Listo." -ForegroundColor Green
Write-Host "  Web:      http://127.0.0.1:$webPort"
Write-Host "  Central:  http://127.0.0.1:$apiPort/health/live"
Write-Host "  Claves:   $envPath (guardar una copia en lugar seguro)"
Write-Host "  Respaldo: $InstallRoot\respaldar-base.ps1 -Programar"
