<#
.SYNOPSIS
  Diagnostica y (opcionalmente) reinicia un edge-agent y sus adaptadores
  USB-serie (CH340 u otro), consolidando en un solo script lo que se hizo
  a mano via SSH durante el incidente de lcc01 (2026-08-19/20).

.DESCRIPTION
  Corre EN el host del edge (no requiere SSH/base64 desde otra maquina).

  Diagnostico (siempre, sin tocar nada):
    - Estado de la tarea programada y del proceso edge-agent.
    - Estado de los puertos COM que calcen -PortsAdapterFilter.
    - Configuracion de energia USB (suspension selectiva + power management
      del hub raiz) - causa raiz confirmada de la recurrencia "cada manana"
      documentada en docs/finding-lcc01-bala11-13-silent-serial.md.
    - Ultimas lineas de edge.err.log (errores recientes de puerto/protocolo).
    - Si -EdgeCode y -DbContainer estan disponibles: antiguedad real del
      ultimo dato por tag (tag_current_state), no solo el estado "conectado"
      - ver docs/runbook-core-operations.md, seccion 2 (puntos 5-6), para
      por que esto importa mas que el estado de conexion.

  Reinicio (solo si no se pasa -DiagnoseOnly):
    - Detiene la tarea y mata el proceso (libera los puertos).
    - Cicla (Disable/Enable-PnpDevice) los adaptadores que calcen el filtro,
      salvo que se pase -SkipPortCycle.
    - Reinicia la tarea y verifica que el proceso y los puertos volvieron
      a conectar sin error.

.PARAMETER TaskName
  Nombre de la tarea programada del edge-agent.

.PARAMETER ProcessName
  Nombre del proceso a verificar/matar (sin .exe).

.PARAMETER PortsAdapterFilter
  Filtro de FriendlyName para Get-PnpDevice -Class Ports (wildcard).

.PARAMETER LogDir
  Carpeta de logs del wrapper (edge.out.log / edge.err.log / edge.task.log).

.PARAMETER EdgeCode
  edge_code en central (ej. 'lcc01') para el chequeo de frescura de datos.
  Si se omite, se salta ese chequeo.

.PARAMETER DbContainer
  Nombre del contenedor docker de TimescaleDB/Postgres, si corre localmente
  en este mismo host (deployment "todo en uno" como lcc01). Si no existe o
  no responde, el chequeo se salta sin error.

.PARAMETER StaleWarnMinutes
  Antiguedad (en minutos) de dato por tag a partir de la cual se marca
  como sospechoso en el reporte (no es un umbral de negocio, solo de aviso).

.PARAMETER DiagnoseOnly
  Si se pasa, solo reporta - no detiene ni reinicia nada.

.PARAMETER SkipPortCycle
  Si se pasa junto con un reinicio, reinicia el proceso pero NO cicla los
  adaptadores PnP (util si ya se sabe que el problema no es el driver).

.EXAMPLE
  # Solo diagnostico, sin tocar nada
  .\edge-diagnose-and-restart.ps1 -EdgeCode lcc01 -DiagnoseOnly

.EXAMPLE
  # Diagnostico + reinicio completo (proceso + ciclo de puertos)
  .\edge-diagnose-and-restart.ps1 -EdgeCode lcc01
#>
param(
    [string]$TaskName = "ifascada-edge",
    [string]$ProcessName = "edge-agent",
    [string]$PortsAdapterFilter = "*CH340*",
    [string]$LogDir = "C:\ProgramData\ifascada\edge\logs",
    [string]$EdgeCode,
    [string]$DbContainer = "ifascada-timescaledb",
    [int]$StaleWarnMinutes = 15,
    [switch]$DiagnoseOnly,
    [switch]$SkipPortCycle,
    [int]$WaitAfterRestartSeconds = 5
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Write-Section([string]$Title) {
    Write-Host ""
    Write-Host "=== $Title ==="
}

function Get-TaskAndProcessState {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    $proc = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
        Select-Object -First 1
    [PSCustomObject]@{
        TaskState    = if ($task) { $task.State } else { "NOT_FOUND" }
        ProcessId    = if ($proc) { $proc.Id } else { $null }
        StartTime    = if ($proc) { $proc.StartTime } else { $null }
        RunningSince = if ($proc) { (Get-Date) - $proc.StartTime } else { $null }
    }
}

function Get-PortsStatus {
    Get-PnpDevice -Class Ports -ErrorAction SilentlyContinue |
        Where-Object FriendlyName -like $PortsAdapterFilter |
        Select-Object FriendlyName, Status, InstanceId
}

function Get-UsbPowerManagementReport {
    $report = [ordered]@{
        SelectiveSuspendAc = $null
        SelectiveSuspendDc = $null
        RootHubs           = @()
    }
    try {
        $q = powercfg /q SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 2>$null
        $acLine = $q | Select-String "corriente alterna actual|AC power"
        $dcLine = $q | Select-String "corriente continua actual|DC power"
        $report.SelectiveSuspendAc = if ($acLine -match "0x00000001") { "Habilitado" } elseif ($acLine -match "0x00000000") { "Deshabilitado" } else { "desconocido" }
        $report.SelectiveSuspendDc = if ($dcLine -match "0x00000001") { "Habilitado" } elseif ($dcLine -match "0x00000000") { "Deshabilitado" } else { "desconocido" }
    } catch {
        $report.SelectiveSuspendAc = "no se pudo leer ($($_.Exception.Message))"
    }
    try {
        $hubs = Get-CimInstance -Namespace root\wmi -ClassName MSPower_DeviceEnable -ErrorAction SilentlyContinue |
            Where-Object { $_.InstanceName -like "*ROOT_HUB*" }
        $report.RootHubs = $hubs | ForEach-Object {
            [PSCustomObject]@{ InstanceName = $_.InstanceName; AllowPowerOff = $_.Enable }
        }
    } catch {
        # WMI namespace puede no estar disponible en todos los hosts; no es fatal.
    }
    [PSCustomObject]$report
}

function Get-RecentErrors([int]$Lines = 20) {
    $path = Join-Path $LogDir "edge.err.log"
    if (Test-Path $path) {
        Get-Content -Path $path -Tail $Lines
    } else {
        @("(no existe $path)")
    }
}

function Get-TagFreshnessReport {
    if (-not $EdgeCode) { return $null }
    $running = docker inspect -f "{{.State.Running}}" $DbContainer 2>$null
    if ($LASTEXITCODE -ne 0 -or $running.Trim() -ne "true") {
        Write-Host "  (contenedor '$DbContainer' no disponible en este host - se omite chequeo de frescura de datos)"
        return $null
    }
    $sql = "SELECT t.tag_code, tcs.value_json, tcs.ts, EXTRACT(EPOCH FROM (now() - tcs.ts))::bigint AS age_secs " +
        "FROM tag_current_state tcs " +
        "JOIN tags t ON t.id = tcs.tag_id " +
        "JOIN devices d ON d.id = t.device_id " +
        "JOIN connections c ON c.id = d.connection_id " +
        "JOIN edges e ON e.id = c.edge_id " +
        "WHERE e.edge_code = '$EdgeCode' " +
        "ORDER BY t.tag_code;"
    docker exec $DbContainer psql -U postgres -d rustscada -t -A -F"|" -c $sql 2>$null |
        Where-Object { $_ -match '\|' } |
        ForEach-Object {
            $parts = $_ -split '\|'
            [PSCustomObject]@{
                TagCode  = $parts[0]
                Value    = $parts[1]
                Ts       = $parts[2]
                AgeMins  = [math]::Round([double]$parts[3] / 60, 1)
                Suspect  = ([double]$parts[3] / 60) -gt $StaleWarnMinutes
            }
        }
}

function Invoke-Diagnosis {
    Write-Section "Tarea y proceso ($TaskName / $ProcessName)"
    $state = Get-TaskAndProcessState
    $state | Format-List

    Write-Section "Puertos COM (filtro: $PortsAdapterFilter)"
    $ports = Get-PortsStatus
    if ($ports) { $ports | Format-Table -AutoSize } else { Write-Host "  (sin puertos que calcen el filtro)" }

    Write-Section "Gestion de energia USB (causa raiz conocida - ver finding lcc01)"
    $power = Get-UsbPowerManagementReport
    Write-Host "  Suspension selectiva USB (plan activo): AC=$($power.SelectiveSuspendAc) DC=$($power.SelectiveSuspendDc)"
    if ($power.RootHubs) {
        $power.RootHubs | ForEach-Object {
            $flag = if ($_.AllowPowerOff) { "  <-- HABILITADO: puede causar 'conectado pero mudo' tras inactividad" } else { "" }
            Write-Host ("  Hub raiz {0}: AllowPowerOff={1}{2}" -f $_.InstanceName, $_.AllowPowerOff, $flag)
        }
    } else {
        Write-Host "  (no se pudo leer el estado de power management del hub raiz)"
    }

    Write-Section "Errores recientes (edge.err.log, ultimas 20 lineas)"
    Get-RecentErrors -Lines 20 | ForEach-Object { Write-Host "  $_" }

    Write-Section "Frescura de dato por tag (edge_code=$EdgeCode)"
    if ($EdgeCode) {
        $tags = @(Get-TagFreshnessReport)
        if ($tags.Count -gt 0) {
            $tags | Format-Table -AutoSize
            $suspects = @($tags | Where-Object Suspect)
            if ($suspects.Count -gt 0) {
                Write-Host ""
                Write-Host ("  ATENCION: {0} tag(s) sin dato fresco hace mas de {1} min:" -f $suspects.Count, $StaleWarnMinutes)
                $suspects | ForEach-Object { Write-Host ("    - {0}: {1} min" -f $_.TagCode, $_.AgeMins) }
            }
        }
    } else {
        Write-Host "  (pasa -EdgeCode para habilitar este chequeo)"
    }
}

function Invoke-Restart {
    Write-Section "Deteniendo tarea y proceso"
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2

    if (-not $SkipPortCycle) {
        Write-Section "Ciclando adaptadores ($PortsAdapterFilter)"
        Get-PnpDevice -Class Ports -ErrorAction SilentlyContinue |
            Where-Object FriendlyName -like $PortsAdapterFilter |
            ForEach-Object {
                Write-Host "  Disabling $($_.InstanceId)"
                Disable-PnpDevice -InstanceId $_.InstanceId -Confirm:$false -ErrorAction Continue
                Start-Sleep -Seconds 2
                Enable-PnpDevice -InstanceId $_.InstanceId -Confirm:$false -ErrorAction Continue
                Write-Host "  Cycled $($_.InstanceId)"
            }
        Start-Sleep -Seconds 2
        Get-PortsStatus | Format-Table -AutoSize
    } else {
        Write-Host ""
        Write-Host "(SkipPortCycle: no se toco ningun adaptador PnP)"
    }

    Write-Section "Reiniciando tarea"
    Start-ScheduledTask -TaskName $TaskName
    Start-Sleep -Seconds $WaitAfterRestartSeconds

    Write-Section "Verificacion post-reinicio"
    Get-TaskAndProcessState | Format-List
    Write-Host "Ultimas lineas de edge.out.log:"
    $outPath = Join-Path $LogDir "edge.out.log"
    if (Test-Path $outPath) { Get-Content -Path $outPath -Tail 15 | ForEach-Object { Write-Host "  $_" } }
    Write-Host ""
    Write-Host "Errores nuevos (edge.err.log):"
    Get-RecentErrors -Lines 10 | ForEach-Object { Write-Host "  $_" }
}

Write-Host "Edge diagnose-and-restart - $(Get-Date -Format o)"
Write-Host "Task=$TaskName Process=$ProcessName PortsFilter=$PortsAdapterFilter EdgeCode=$(if ($EdgeCode) { $EdgeCode } else { '(n/a)' })"

Invoke-Diagnosis

if ($DiagnoseOnly) {
    Write-Host ""
    Write-Host "(-DiagnoseOnly: no se reinicio nada)"
    exit 0
}

Invoke-Restart

Write-Host ""
Write-Host "Listo. Recuerda: 'conectado' no prueba que haya dato fresco. Vuelve a correr con -DiagnoseOnly en unos minutos, o dispara un cambio real en el dispositivo, para confirmar."
