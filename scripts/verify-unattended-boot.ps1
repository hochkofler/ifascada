<#
.SYNOPSIS
  Verifica que el stack SCADA vuelve solo despues de un arranque, sin que
  nadie inicie sesion a mano.

.DESCRIPTION
  Corre EN el host donde conviven el edge y el stack Docker (caso lcc01 /
  192.168.103.154). Responde una sola pregunta: tras el ultimo arranque,
  la cadena completa se levanto sola?

  La cadena es:

    arranque de Windows
      -> autologon del usuario (HKLM\...\Winlogon\AutoAdminLogon)
        -> HKCU\...\Run lanza Docker Desktop
          -> los contenedores suben por su restart=unless-stopped
            -> el edge, que ya estaba arriba, encuentra broker y publica

  Cualquier eslabon roto deja al edge leyendo balanzas e imprimiendo tickets
  con datos que nunca llegan a central -- el incidente del 2026-09-12, donde
  se perdieron 1 dia 12 h de datos porque nadie inicio sesion en todo el fin
  de semana. Ver docs/finding-lcc01-bala11-13-silent-serial.md.

  El script no cambia nada: solo mide y reporta.

.PARAMETER ExpectedUser
  Cuenta que deberia entrar sola por autologon.

.PARAMETER ApiUrl
  Endpoint de salud del central-server.

.PARAMETER EdgeCode
  edge_code en central, para comprobar que volvio a llegar dato.

.PARAMETER DbContainer
  Contenedor de TimescaleDB, para la consulta de frescura.

.EXAMPLE
  .\verify-unattended-boot.ps1
#>
[CmdletBinding()]
param(
    [string]$ExpectedUser = 'IFA',
    [string]$ApiUrl = 'http://127.0.0.1:8088/health/live',
    [string]$EdgeCode = 'lcc01',
    [string]$DbContainer = 'ifascada-timescaledb',
    [string]$DbName = 'rustscada',
    [string]$DbUser = 'postgres',
    [int]$MaxSegundosHastaLogon = 300
)

$ErrorActionPreference = 'Continue'
$fallos = @()

function Write-Paso($titulo) {
    Write-Host ''
    Write-Host "== $titulo" -ForegroundColor Cyan
}

$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
Write-Host "Ultimo arranque: $boot  (hace $([int]((Get-Date) - $boot).TotalMinutes) min)"

# 1. El autologon esta configurado?
Write-Paso '1. Configuracion de autologon'
$w = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
Write-Host "  AutoAdminLogon = '$($w.AutoAdminLogon)'  DefaultUserName = '$($w.DefaultUserName)'"
if ($w.AutoAdminLogon -ne '1') {
    $fallos += 'AutoAdminLogon no esta en 1: tras un apagon nadie inicia sesion y Docker no arranca.'
}

# 2. Entro solo el usuario despues del arranque?
Write-Paso '2. Inicio de sesion tras el arranque'
$logon = Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4624; StartTime=$boot} -ErrorAction SilentlyContinue |
    ForEach-Object {
        $x = [xml]$_.ToXml()
        $tipo = ($x.Event.EventData.Data | Where-Object Name -eq 'LogonType').'#text'
        $usr  = ($x.Event.EventData.Data | Where-Object Name -eq 'TargetUserName').'#text'
        if ($tipo -in '2','11' -and $usr -eq $ExpectedUser) {
            [pscustomobject]@{ Hora = $_.TimeCreated; Usuario = $usr }
        }
    } | Sort-Object Hora | Select-Object -First 1

if ($logon) {
    $demora = [int]($logon.Hora - $boot).TotalSeconds
    Write-Host "  $($logon.Usuario) inicio sesion a las $($logon.Hora) ($demora s despues del arranque)"
    # Un autologon entra en segundos. Una demora larga significa que entro una
    # persona a mano -- que es justamente el fallo que este script busca, y que
    # de otro modo se disfraza de exito porque al final el stack quedo arriba.
    if ($demora -gt $MaxSegundosHastaLogon) {
        $fallos += "El inicio de sesion tardo $demora s (mas de $MaxSegundosHastaLogon): no fue automatico, entro alguien a mano."
    } else {
        Write-Host '  OK: entro solo.' -ForegroundColor Green
    }
} else {
    Write-Host "  SIN inicio de sesion de $ExpectedUser desde el arranque" -ForegroundColor Red
    $fallos += "Nadie inicio sesion como $ExpectedUser tras el arranque: Docker Desktop no puede haber arrancado solo."
}

# 3. Motor Docker y contenedores
Write-Paso '3. Motor Docker y contenedores'
$docker = docker ps --format '{{.Names}} :: {{.Status}}' 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "  Docker no responde: $docker" -ForegroundColor Red
    $fallos += 'El motor Docker no responde: sin broker ni base, el edge publica al vacio.'
} else {
    $docker | ForEach-Object { Write-Host "  $_" }
    # Ojo: `$docker -notmatch ...` sobre un array devuelve el SUBCONJUNTO que no
    # calza, no un booleano -- y un array no vacio es siempre $true. Hay que
    # preguntar por la ausencia de coincidencias, no por la negacion del match.
    $texto = $docker -join "`n"
    foreach ($req in 'ifascada-mosquitto','ifascada-central-server','ifascada-timescaledb') {
        if ($texto -notlike "*$req*") {
            $fallos += "El contenedor $req no esta arriba."
        }
    }
}

# 4. Cuanto tardo el broker en estar disponible desde el arranque
Write-Paso '4. Demora del broker desde el arranque'
$mosq = docker logs ifascada-mosquitto -t 2>&1 | Select-String 'running mosquitto as user' | Select-Object -Last 1
if ($mosq) {
    $marca = ($mosq.Line -split ' ')[0]
    try {
        $inicio = [datetime]::Parse($marca).ToLocalTime()
        Write-Host "  mosquitto arranco: $inicio ($([int]($inicio - $boot).TotalSeconds) s despues del arranque)"
    } catch {
        Write-Host "  mosquitto arranco: $marca"
    }
} else {
    Write-Host '  Sin marca de arranque de mosquitto en sus logs.'
}

# 5. La API de central responde
Write-Paso '5. API de central'
try {
    $r = Invoke-RestMethod $ApiUrl -TimeoutSec 5
    Write-Host "  OK: $($r | ConvertTo-Json -Compress)"
} catch {
    Write-Host "  La API no responde: $($_.Exception.Message)" -ForegroundColor Red
    $fallos += 'El central-server no responde en su endpoint de salud.'
}

# 6. El edge volvio a hablar con central despues del arranque
#    Se mira el LATIDO, no la telemetria: las balanzas son on_message y pueden
#    pasar horas quietas sin que eso signifique nada malo (ver la nota sobre
#    edges bajo solicitud en docs/runbook-core-operations.md). El latido, en
#    cambio, va cada 30 s siempre que haya sesion con el broker.
Write-Paso '6. Latido del edge recibido por central desde el arranque'
$bootUtc = $boot.ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss')
$sql = @"
SELECT count(*) AS recibidos,
       COALESCE(max(h.ts)::text, 'nunca') AS ultimo
FROM edge_health_events h JOIN edges e ON e.id = h.edge_id
WHERE e.edge_code = '$EdgeCode' AND h.ts >= TIMESTAMPTZ '$bootUtc+00';
"@
$out = $sql | docker exec -i $DbContainer psql -U $DbUser -d $DbName -t -A -F' | ' 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "  No se pudo consultar la base: $out" -ForegroundColor Yellow
} else {
    Write-Host "  recibidos | ultimo:  $($out -join ' ')"
    if (($out -join '') -match '^\s*0\s*\|') {
        $fallos += "Central no recibio ni un latido de $EdgeCode desde el arranque."
    }
}

# 7. El inicio de sesion fue autologon de verdad, o ARSO?
#    ARSO (Automatic Restart Sign-On) reabre la sesion tras un reinicio ORDENADO
#    y deja `AutoLogonSID` en Winlogon. Sirve para un `shutdown /r`, pero NO para
#    un corte de luz, que es el escenario que importa: ahi no hay oportunidad de
#    guardar el estado. Un exito por ARSO es un falso positivo de esta prueba.
Write-Paso '7. El logon fue autologon o ARSO?'
if ($w.AutoLogonSID) {
    Write-Host "  AutoLogonSID presente: el logon lo hizo ARSO, no el autologon." -ForegroundColor Yellow
    $fallos += 'El inicio de sesion vino de ARSO (reinicio ordenado). Un corte de luz NO lo dispara: la prueba no cubre el caso real.'
} else {
    Write-Host '  Sin rastro de ARSO: el logon vino del autologon configurado.'
}

# Veredicto
Write-Paso 'VEREDICTO'
if ($fallos.Count -eq 0) {
    Write-Host '  El stack volvio solo. Cadena completa verificada.' -ForegroundColor Green
    exit 0
} else {
    Write-Host '  La cadena NO se completo sola:' -ForegroundColor Red
    $fallos | ForEach-Object { Write-Host "   - $_" -ForegroundColor Red }
    exit 1
}
