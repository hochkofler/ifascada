<#
.SYNOPSIS
  Lee un puerto serie y muestra cada byte que llega (texto + hexadecimal), para verificar
  balanzas u otros equipos serie. Version PowerShell de leer_com.py: funciona en cualquier
  Windows 10/11 sin instalar nada.

.DESCRIPTION
  IMPORTANTE: el puerto lo puede tener UN solo programa. Si el edge de iFASCADA corre, el
  puerto da "Acceso denegado". Usar -DetenerEdge (requiere Administrador): detiene el edge
  mientras dura la lectura y lo vuelve a arrancar al terminar.

.EXAMPLE
  .\leer-com.ps1 -DetenerEdge
  COM5 a 9600 8N1 hasta Ctrl+C.

.EXAMPLE
  .\leer-com.ps1 -Baud 2400 -Formato 7E1 -DetenerEdge

.EXAMPLE
  .\leer-com.ps1 -Enviar 'SI\r\n' -Cada 1 -DetenerEdge
  Pide el peso cada 1 s (Mettler: SI; Ohaus: P; Sartorius: \x1bP).

.EXAMPLE
  .\leer-com.ps1 -Buscar -DetenerEdge
  Prueba velocidades y paridades comunes. Apretar el boton de imprimir durante la prueba.
#>
param(
    [string]$Puerto = "COM5",
    [int]$Baud = 9600,
    [ValidatePattern('^[78][NEOneo][12]$')]
    [string]$Formato = "8N1",
    [string]$Enviar,
    [double]$Cada = 0,
    [int]$Segundos = 0,
    [switch]$Buscar,
    [double]$Ventana = 2,
    [switch]$SinDtr,
    [switch]$SinRts,
    [string]$Log,
    [switch]$DetenerEdge
)

$ErrorActionPreference = "Stop"

function Convert-Escapes([string]$s) {
    $s = $s -replace '\\r', "`r" -replace '\\n', "`n" -replace '\\t', "`t"
    return [regex]::Replace($s, '\\x([0-9A-Fa-f]{2})', { param($m) [string][char][Convert]::ToInt32($m.Groups[1].Value, 16) })
}

function Format-Bytes($bytes) {
    $txt = -join ($bytes | ForEach-Object {
        if ($_ -eq 13) { '\r' } elseif ($_ -eq 10) { '\n' }
        elseif ($_ -ge 32 -and $_ -le 126) { [string][char]$_ } else { '<{0:X2}>' -f $_ } })
    $hex = ($bytes | ForEach-Object { '{0:X2}' -f $_ }) -join ' '
    return @($txt, $hex)
}

function Get-PctLegible($bytes) {
    if ($bytes.Count -eq 0) { return 0 }
    $ok = @($bytes | Where-Object { ($_ -ge 32 -and $_ -le 126) -or $_ -eq 10 -or $_ -eq 13 }).Count
    return [int](100 * $ok / $bytes.Count)
}

function Open-Puerto([int]$b, [string]$f) {
    $paridad = @{ N = "None"; E = "Even"; O = "Odd" }[$f.Substring(1, 1).ToUpper()]
    $stop = @{ "1" = "One"; "2" = "Two" }[$f.Substring(2, 1)]
    $sp = New-Object System.IO.Ports.SerialPort $Puerto, $b, $paridad, ([int]$f.Substring(0, 1)), $stop
    $sp.ReadTimeout = 100
    $sp.DtrEnable = -not $SinDtr
    $sp.RtsEnable = -not $SinRts
    try { $sp.Open() } catch {
        $m = $_.Exception.Message
        if ($m -match 'denegado|denied') {
            throw "No se pudo abrir ${Puerto}: lo tiene otro programa (probablemente el edge). Usar -DetenerEdge."
        }
        throw "No se pudo abrir ${Puerto}: $m"
    }
    return $sp
}

function Read-Disponible($sp) {
    $l = New-Object System.Collections.Generic.List[byte]
    while ($sp.BytesToRead -gt 0) { $l.Add([byte]$sp.ReadByte()) }
    # La coma evita que PowerShell desarme la lista al devolverla: vacia llegaria como $null
    # (y AddRange falla), con un solo byte llegaria como escalar.
    return , $l
}

function Write-Salida([string]$linea) {
    Write-Host $linea
    if ($Log) { Add-Content -Path $Log -Value $linea -Encoding UTF8 }
}

function Invoke-Escuchar([string]$texto) {
    $sp = Open-Puerto $Baud $Formato
    Write-Salida ("Escuchando {0} a {1} {2} (DSR={3} CTS={4} CD={5}). Ctrl+C para terminar." -f `
        $Puerto, $Baud, $Formato.ToUpper(), $sp.DsrHolding, $sp.CtsHolding, $sp.CDHolding)
    if ($texto) { Write-Salida ("Enviando {0} cada {1} s" -f ($texto -replace "`r", '\r' -replace "`n", '\n'), $Cada) }
    $total = 0
    $linea = New-Object System.Collections.Generic.List[byte]
    $proximo = [datetime]::MinValue
    $fin = if ($Segundos -gt 0) { (Get-Date).AddSeconds($Segundos) } else { [datetime]::MaxValue }
    try {
        while ((Get-Date) -lt $fin) {
            if ($texto -and (Get-Date) -ge $proximo) {
                $sp.Write($texto)
                $proximo = if ($Cada -gt 0) { (Get-Date).AddSeconds($Cada) } else { [datetime]::MaxValue }
            }
            $datos = Read-Disponible $sp
            if ($datos.Count -eq 0) {
                if ($linea.Count -gt 0) {
                    $t, $h = Format-Bytes $linea
                    Write-Salida ("{0}  {1,-50}  hex: {2}" -f (Get-Date -Format 'HH:mm:ss.fff'), $t, $h)
                    $linea.Clear()
                }
                Start-Sleep -Milliseconds 80
                continue
            }
            $total += $datos.Count
            foreach ($b in $datos) {
                $linea.Add($b)
                if ($b -eq 10 -or $b -eq 13) {
                    $t, $h = Format-Bytes $linea
                    Write-Salida ("{0}  {1,-50}  hex: {2}" -f (Get-Date -Format 'HH:mm:ss.fff'), $t, $h)
                    $linea.Clear()
                }
            }
        }
    } finally {
        $sp.Close()
        Write-Salida "Total recibido: $total bytes."
    }
}

function Invoke-Buscar([string]$texto) {
    $velocidades = 9600, 4800, 2400, 1200, 19200, 38400, 57600, 115200
    $formatos = "8N1", "7E1", "7O1", "8E1", "8O1"
    Write-Host ("Probando {0} combinaciones en {1}, {2} s cada una." -f ($velocidades.Count * $formatos.Count), $Puerto, $Ventana)
    if (-not $texto) { Write-Host "Si el equipo solo manda con boton, apretarlo DURANTE la prueba." }
    $res = @()
    foreach ($f in $formatos) {
        foreach ($b in $velocidades) {
            $sp = Open-Puerto $b $f
            Start-Sleep -Milliseconds 200
            $sp.DiscardInBuffer()
            if ($texto) { $sp.Write($texto) }
            $acum = New-Object System.Collections.Generic.List[byte]
            $fin = (Get-Date).AddSeconds($Ventana)
            while ((Get-Date) -lt $fin) { $acum.AddRange((Read-Disponible $sp)); Start-Sleep -Milliseconds 50 }
            $sp.Close()
            $pct = Get-PctLegible $acum
            $t, $null = Format-Bytes ($acum | Select-Object -First 60)
            Write-Host ("  {0} {1,6} -> {2,4} bytes, {3,3}% legible  {4}" -f $f, $b, $acum.Count, $pct, $t)
            if ($acum.Count -gt 0) { $res += [pscustomobject]@{ Pct = $pct; N = $acum.Count; F = $f; B = $b } }
        }
    }
    if ($res.Count -eq 0) {
        Write-Host "`nNo llego NADA en ninguna combinacion: el equipo no transmite (apagado, salida desactivada,"
        Write-Host "solo envia con boton, o el cable no es el correcto)."
        return
    }
    $m = $res | Sort-Object Pct, N -Descending | Select-Object -First 1
    Write-Host ("`nMejor candidato: {0} {1} ({2}% legible, {3} bytes)." -f $m.B, $m.F, $m.Pct, $m.N)
    Write-Host ("Confirmar con: .\leer-com.ps1 -Baud {0} -Formato {1}" -f $m.B, $m.F)
}

$texto = $null
if ($Enviar) { $texto = Convert-Escapes $Enviar }

$tareaEdge = "ifascada-edge"
$edgeDetenido = $false
if ($DetenerEdge -and (Get-ScheduledTask -TaskName $tareaEdge -ErrorAction SilentlyContinue)) {
    Write-Host "Deteniendo el edge para liberar $Puerto..."
    Stop-ScheduledTask -TaskName $tareaEdge
    Get-Process edge-supervisor -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 1
    Get-Process edge-agent -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2
    $edgeDetenido = $true
}
try {
    if ($Buscar) { Invoke-Buscar $texto } else { Invoke-Escuchar $texto }
} finally {
    if ($edgeDetenido) {
        Start-ScheduledTask -TaskName $tareaEdge
        Write-Host "Edge arrancado de nuevo."
    }
}
