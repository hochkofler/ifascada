<#
.SYNOPSIS
  Escucha un puerto COM y muestra todo lo que llega, sea texto o binario.

.DESCRIPTION
  Herramienta de diagnostico fuera del SCADA: no envia nada, solo escucha.
  Agrupa los bytes en "tramas" separadas por silencio y muestra cada trama
  como volcado hex + vista de caracteres (los no imprimibles salen como '.').
  Cuenta errores de framing/paridad, que son la senal tipica de baud rate
  equivocado. Todo queda tambien en un archivo de log.

  Modo -Scan: prueba velocidades/paridades comunes durante unos segundos cada
  una y resume cuantos bytes y errores hubo en cada configuracion.

.EXAMPLE
  .\serial-listen.ps1                      # menu: elegir puerto y modo
  .\serial-listen.ps1 -Port COM7           # COM7 @ 9600 8N1, sin preguntar
  .\serial-listen.ps1 -Port COM3 -Baud 2400
  .\serial-listen.ps1 -Baud 1200 -Parity Odd -DataBits 7
  .\serial-listen.ps1 -Scan -ScanSeconds 15
#>
param(
  # vacio = elegir de un menu con los puertos presentes
  [string]$Port = '',
  [int]$Baud = 9600,
  [ValidateSet('None','Even','Odd','Mark','Space')][string]$Parity = 'None',
  [ValidateSet(7,8)][int]$DataBits = 8,
  [ValidateSet('One','Two')][string]$StopBits = 'One',
  # silencio (ms) que separa una trama de la siguiente
  [int]$GapMs = 50,
  [switch]$Scan,
  [int]$ScanSeconds = 10,
  [string]$LogDir = $PSScriptRoot
)

$ErrorActionPreference = 'Stop'
$interactive = -not (@('Port','Baud','Parity','DataBits','StopBits','Scan') | Where-Object { $PSBoundParameters.ContainsKey($_) })

function Get-PortList {
  # Nombre COM + descripcion del dispositivo (FTDI, CH340, ...)
  $names = @{}
  Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%(COM%'" -ErrorAction SilentlyContinue | ForEach-Object {
    if ($_.Name -match '\((COM\d+)\)') { $names[$Matches[1]] = $_.Name }
  }
  [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object { [int]($_ -replace '\D', '') } | ForEach-Object {
    [pscustomobject]@{ Port = $_; Desc = $(if ($names[$_]) { $names[$_] } else { $_ }) }
  }
}

function Select-Port {
  $list = @(Get-PortList)
  if ($list.Count -eq 0) { Write-Host 'No hay ningun puerto COM en esta PC.' -ForegroundColor Red; return $null }
  Write-Host ''
  Write-Host 'Puertos COM disponibles:' -ForegroundColor Cyan
  for ($i = 0; $i -lt $list.Count; $i++) { Write-Host ('  {0}) {1}' -f ($i + 1), $list[$i].Desc) }
  while ($true) {
    $ans = Read-Host ("Numero de puerto [1-{0}, Enter = 1]" -f $list.Count)
    if ($ans -eq '') { return $list[0].Port }
    $n = 0
    if ([int]::TryParse($ans, [ref]$n) -and $n -ge 1 -and $n -le $list.Count) { return $list[$n - 1].Port }
    if ($list.Port -contains $ans.ToUpper()) { return $ans.ToUpper() }
    Write-Host 'Opcion invalida.' -ForegroundColor Yellow
  }
}

if (-not $Port) {
  $Port = Select-Port
  if (-not $Port) { Read-Host 'Enter para salir'; exit 1 }
}

if ($interactive) {
  Write-Host ''
  Write-Host 'Modo:' -ForegroundColor Cyan
  Write-Host '  1) Escuchar a 9600 8N1'
  Write-Host '  2) Escuchar con otra velocidad / paridad'
  Write-Host '  3) Scan: probar velocidades comunes (si no se sabe la config)'
  $mode = Read-Host 'Opcion [Enter = 1]'
  if ($mode -eq '2') {
    $b = Read-Host 'Baud rate [9600]'; if ($b) { $Baud = [int]$b }
    $par = Read-Host 'Paridad: N, E, O [N]'
    switch ($par.ToUpper()) { 'E' { $Parity = 'Even' } 'O' { $Parity = 'Odd' } default { $Parity = 'None' } }
    $bits = Read-Host 'Bits de datos: 7 u 8 [8]'; if ($bits -eq '7') { $DataBits = 7 }
    $stop = Read-Host 'Bits de parada: 1 o 2 [1]'; if ($stop -eq '2') { $StopBits = 'Two' }
  }
  elseif ($mode -eq '3') { $Scan = $true }
}

$logFile = Join-Path $LogDir ("serial-listen-{0}-{1:yyyyMMdd-HHmmss}.log" -f $Port, (Get-Date))

function Log([string]$msg, [string]$color = 'Gray') {
  Write-Host $msg -ForegroundColor $color
  Add-Content -Path $logFile -Value $msg -Encoding UTF8
}

function Format-Frame([byte[]]$bytes) {
  # 16 bytes por linea: offset | hex | caracteres
  $lines = @()
  for ($i = 0; $i -lt $bytes.Length; $i += 16) {
    $chunk = $bytes[$i..([Math]::Min($i + 15, $bytes.Length - 1))]
    $hex = ($chunk | ForEach-Object { $_.ToString('X2') }) -join ' '
    $txt = -join ($chunk | ForEach-Object { if ($_ -ge 0x20 -and $_ -le 0x7E) { [char]$_ } else { '.' } })
    $lines += ('    {0:X4}  {1,-47}  |{2}|' -f $i, $hex, $txt)
  }
  $lines
}

function Open-Port([int]$b, [string]$par, [int]$bits, [string]$stop) {
  $p = New-Object System.IO.Ports.SerialPort $Port, $b, $par, $bits, $stop
  $p.ReadBufferSize = 65536
  # Las lineas de control quedan bajas: algunos convertidores RS485 usan RTS
  # para la direccion, y en bajo quedan en modo recepcion.
  $p.DtrEnable = $false
  $p.RtsEnable = $false
  $p.Open()
  $p
}

if ([System.IO.Ports.SerialPort]::GetPortNames() -notcontains $Port) {
  Log ("El puerto {0} no existe. Disponibles: {1}" -f $Port, ((Get-PortList).Port -join ', ')) 'Red'
  Read-Host 'Enter para salir'; exit 1
}
Log ("Puerto: {0}" -f ((Get-PortList | Where-Object Port -eq $Port).Desc))

# ---------------------------------------------------------------- modo scan
if ($Scan) {
  $configs = @(
    @(9600,'None',8), @(4800,'None',8), @(2400,'None',8), @(1200,'None',8),
    @(19200,'None',8), @(38400,'None',8), @(57600,'None',8), @(115200,'None',8),
    @(9600,'Even',7), @(9600,'Odd',7), @(2400,'Even',7), @(1200,'Odd',7)
  )
  Log ("SCAN de {0}: {1} configuraciones x {2} s. Aprieta Print en la balanza varias veces durante el scan." -f $Port, $configs.Count, $ScanSeconds) 'Cyan'
  $results = @()
  foreach ($c in $configs) {
    $label = '{0} {1}{2}1' -f $c[0], $c[2], $c[1].Substring(0,1)
    try { $p = Open-Port $c[0] $c[1] $c[2] 'One' } catch { Log "  $label : no abre ($($_.Exception.Message))" 'Red'; continue }
    $global:serialErrs = 0
    $ev = Register-ObjectEvent -InputObject $p -EventName ErrorReceived -Action { $global:serialErrs++ }
    $got = New-Object System.Collections.Generic.List[byte]
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $ScanSeconds) {
      $n = $p.BytesToRead
      if ($n -gt 0) { $buf = New-Object byte[] $n; [void]$p.Read($buf, 0, $n); $got.AddRange($buf) }
      Start-Sleep -Milliseconds 20
    }
    Unregister-Event -SourceIdentifier $ev.Name; $p.Close()
    $printable = ($got | Where-Object { ($_ -ge 0x20 -and $_ -le 0x7E) -or $_ -eq 0x0D -or $_ -eq 0x0A }).Count
    $pct = if ($got.Count) { [int](100 * $printable / $got.Count) } else { 0 }
    $preview = if ($got.Count) { (($got.ToArray()[0..([Math]::Min(15, $got.Count - 1))] | ForEach-Object { $_.ToString('X2') }) -join ' ') } else { '' }
    $color = if ($got.Count -eq 0) { 'DarkGray' } elseif ($global:serialErrs -eq 0) { 'Green' } else { 'Yellow' }
    Log ("  {0,-12} bytes={1,5}  errores={2,3}  texto={3,3}%  {4}" -f $label, $got.Count, $global:serialErrs, $pct, $preview) $color
    $results += [pscustomobject]@{ Config = $label; Bytes = $got.Count; Errores = $global:serialErrs }
  }
  $best = $results | Where-Object Bytes -gt 0 | Sort-Object Errores, @{ e = 'Bytes'; Descending = $true } | Select-Object -First 1
  if ($best) { Log "Candidata: $($best.Config) (con datos y menos errores). Correr el modo normal con esa config." 'Green' }
  else { Log 'No llego NINGUN byte en ninguna configuracion: revisar cableado (A/B en RS485, TX/RX en RS232) o que la balanza tenga la salida serie habilitada.' 'Red' }
  Log "Log: $logFile"
  Read-Host 'Enter para salir'
  exit 0
}

# ---------------------------------------------------------------- modo normal
try { $p = Open-Port $Baud $Parity $DataBits $StopBits }
catch { Log "No se pudo abrir $Port : $($_.Exception.Message)" 'Red'; Log 'Si dice acceso denegado, otro programa (edge-agent, otra consola) tiene el puerto.' 'Yellow'; Read-Host 'Enter para salir'; exit 1 }

$global:serialErrs = 0
$ev = Register-ObjectEvent -InputObject $p -EventName ErrorReceived -Action { $global:serialErrs++ }

Log ("Escuchando {0} @ {1} {2}{3}{4} - no se envia nada. Ctrl+C para salir." -f $Port, $Baud, $DataBits, $Parity.Substring(0,1), $(if ($StopBits -eq 'One') { 1 } else { 2 })) 'Cyan'
Log "Log: $logFile" 'DarkGray'

$frame = New-Object System.Collections.Generic.List[byte]
$frameStart = $null; $lastByte = [Diagnostics.Stopwatch]::StartNew()
$frames = 0; $total = 0; $lastErrs = 0; $idleTick = [Diagnostics.Stopwatch]::StartNew()

try {
  while ($true) {
    $n = $p.BytesToRead
    if ($n -gt 0) {
      $buf = New-Object byte[] $n; [void]$p.Read($buf, 0, $n)
      if ($frame.Count -eq 0) { $frameStart = Get-Date }
      $frame.AddRange($buf); $total += $n
      $lastByte.Restart(); $idleTick.Restart()
    }
    elseif ($frame.Count -gt 0 -and $lastByte.ElapsedMilliseconds -ge $GapMs) {
      $frames++
      Log ("[{0:HH:mm:ss.fff}] trama #{1}: {2} bytes" -f $frameStart, $frames, $frame.Count) 'Green'
      foreach ($l in Format-Frame $frame.ToArray()) { Log $l }
      $frame.Clear()
    }
    if ($global:serialErrs -ne $lastErrs) {
      Log ("  ! {0} error(es) de framing/paridad: probablemente baud o paridad equivocados (probar -Scan)" -f $global:serialErrs) 'Yellow'
      $lastErrs = $global:serialErrs
    }
    if ($idleTick.Elapsed.TotalSeconds -ge 30) {
      Write-Host ("[{0:HH:mm:ss}] ... sin datos en los ultimos 30 s (total {1} bytes, {2} tramas)" -f (Get-Date), $total, $frames) -ForegroundColor DarkGray
      $idleTick.Restart()
    }
    Start-Sleep -Milliseconds 10
  }
}
finally {
  Unregister-Event -SourceIdentifier $ev.Name -ErrorAction SilentlyContinue
  $p.Close()
  Log ("Puerto cerrado. Total {0} bytes en {1} tramas, {2} errores." -f $total, $frames, $global:serialErrs) 'Cyan'
}
