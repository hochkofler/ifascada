<#
.SYNOPSIS
  Respalda la base de iFASCADA (catalogo + historial) a un archivo .dump.

.DESCRIPTION
  En una PC aislada nada sale de la maquina por su cuenta: si el disco falla, se pierde todo lo
  que no se haya copiado a mano. Este script deja un respaldo por dia en -Destino y borra los
  de mas de -DiasRetencion dias. Conviene que -Destino sea OTRO disco, o copiar la carpeta a un
  USB periodicamente.

  -Programar registra una tarea diaria (02:00, usuario SYSTEM) que corre este mismo script.

  Restaurar (sobre una instalacion limpia, con el central detenido):
    docker stop ifascada-central-server
    docker cp .\rustscada-AAAAMMDD-HHMM.dump ifascada-timescaledb:/tmp/restaurar.dump
    docker exec ifascada-timescaledb psql -U postgres -d rustscada -c "SELECT timescaledb_pre_restore();"
    docker exec ifascada-timescaledb pg_restore -U postgres -d rustscada --clean --if-exists /tmp/restaurar.dump
    docker exec ifascada-timescaledb psql -U postgres -d rustscada -c "SELECT timescaledb_post_restore();"
    docker start ifascada-central-server

.EXAMPLE
  .\respaldar-base.ps1 -Destino D:\respaldos-ifascada -Programar
#>
param(
    [string]$Destino = "C:\ifascada\respaldos",
    [int]$DiasRetencion = 14,
    [switch]$Programar
)

$ErrorActionPreference = "Stop"

if ($Programar) {
    $accion = New-ScheduledTaskAction -Execute "powershell.exe" `
        -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Destino `"$Destino`" -DiasRetencion $DiasRetencion"
    $disparo = New-ScheduledTaskTrigger -Daily -At "02:00"
    $quien = New-ScheduledTaskPrincipal -UserId "SYSTEM" -RunLevel Highest -LogonType ServiceAccount
    $ajustes = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName "ifascada-respaldo-base" -Action $accion -Trigger $disparo `
        -Principal $quien -Settings $ajustes -Force | Out-Null
    Write-Host "Tarea diaria 'ifascada-respaldo-base' registrada (02:00 -> $Destino)."
}

New-Item -ItemType Directory -Force -Path $Destino | Out-Null
$archivo = Join-Path $Destino ("rustscada-{0}.dump" -f (Get-Date).ToString("yyyyMMdd-HHmm"))
$tmp = "/tmp/respaldo.dump"

# El dump se arma dentro del contenedor y se copia con docker cp: redirigir la salida binaria
# de pg_dump por PowerShell 5.1 la corrompe (la reinterpreta como texto).
docker exec ifascada-timescaledb pg_dump -U postgres -d rustscada -Fc -f $tmp
if ($LASTEXITCODE -ne 0) { throw "pg_dump fallo (exit $LASTEXITCODE)" }
docker cp "ifascada-timescaledb:$tmp" $archivo
if ($LASTEXITCODE -ne 0) { throw "docker cp fallo (exit $LASTEXITCODE)" }
docker exec ifascada-timescaledb rm -f $tmp | Out-Null

$mb = [math]::Round((Get-Item $archivo).Length / 1MB, 1)
Write-Host "Respaldo: $archivo ($mb MB)"

Get-ChildItem $Destino -Filter "rustscada-*.dump" |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$DiasRetencion) } |
    Remove-Item -Force
