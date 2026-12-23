<#
.SYNOPSIS
  Instala y habilita el servidor SSH en esta PC, sin internet, para dar soporte remoto por la
  red local.

.DESCRIPTION
  1. Instala OpenSSH desde prerequisitos\OpenSSH-Win64-*.msi (el metodo de Windows,
     Add-WindowsCapability, descarga de Windows Update y no funciona sin internet).
  2. Deja el servicio sshd en arranque automatico y PowerShell como consola por defecto.
  3. Autoriza la llave de soporte de soporte\acceso-ssh.pub para las cuentas de Administrador
     (archivo C:\ProgramData\ssh\administrators_authorized_keys).
  4. Abre el puerto 22 SOLO para equipos de la misma subred local. Se aplica a todos los
     perfiles porque una red sin internet Windows la marca como "Publica".

  Para revocar el acceso: borrar la linea de la llave en administrators_authorized_keys, o
  detener el servicio: Stop-Service sshd; Set-Service sshd -StartupType Disabled
#>
param(
    [int]$Puerto = 22
)

$ErrorActionPreference = "Stop"
$pkg = $PSScriptRoot

$p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Abrir PowerShell como Administrador y volver a correr el script."
}

if ($null -eq (Get-Service sshd -ErrorAction SilentlyContinue)) {
    $msi = Get-ChildItem (Join-Path $pkg "prerequisitos") -Filter "OpenSSH-Win64-*.msi" | Select-Object -First 1
    if ($null -eq $msi) { throw "Falta prerequisitos\OpenSSH-Win64-*.msi en el paquete." }
    Write-Host "Instalando $($msi.Name)..."
    $proc = Start-Process msiexec.exe -ArgumentList "/i `"$($msi.FullName)`" /qn /norestart" -Wait -PassThru
    if ($proc.ExitCode -ne 0 -and $proc.ExitCode -ne 3010) { throw "msiexec fallo con codigo $($proc.ExitCode)" }
} else {
    Write-Host "OpenSSH ya estaba instalado."
}

Set-Service sshd -StartupType Automatic
Start-Service sshd

New-Item -Path "HKLM:\SOFTWARE\OpenSSH" -Force | Out-Null
New-ItemProperty -Path "HKLM:\SOFTWARE\OpenSSH" -Name DefaultShell -PropertyType String -Force `
    -Value "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" | Out-Null

$pub = Join-Path $pkg "soporte\acceso-ssh.pub"
if (Test-Path $pub) {
    $llave = (Get-Content $pub -Raw).Trim()
    $auth = "C:\ProgramData\ssh\administrators_authorized_keys"
    New-Item -ItemType Directory -Force -Path (Split-Path $auth) | Out-Null
    $actuales = @()
    if (Test-Path $auth) { $actuales = @(Get-Content $auth) }
    if ($actuales -notcontains $llave) {
        Add-Content -Path $auth -Value $llave -Encoding ASCII
        Write-Host "Llave de soporte autorizada."
    }
    # sshd ignora el archivo si alguien mas que Administradores y SYSTEM puede leerlo.
    icacls $auth /inheritance:r /grant "*S-1-5-32-544:F" /grant "*S-1-5-18:F" | Out-Null
} else {
    Write-Host "Sin soporte\acceso-ssh.pub: solo se podra entrar con usuario y contrasena."
}

$regla = "ifascada soporte SSH (subred local)"
Get-NetFirewallRule -DisplayName $regla -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $regla -Direction Inbound -Action Allow -Protocol TCP `
    -LocalPort $Puerto -RemoteAddress LocalSubnet -Profile Any | Out-Null

Restart-Service sshd
Start-Sleep -Seconds 2
$escucha = Get-NetTCPConnection -LocalPort $Puerto -State Listen -ErrorAction SilentlyContinue
if ($null -eq $escucha) { throw "sshd no esta escuchando en el puerto $Puerto. Revisar: Get-Service sshd" }

Write-Host ""
Write-Host "SSH habilitado." -ForegroundColor Green
Write-Host "  Usuario: $env:USERNAME (tiene que ser Administrador)"
Write-Host "  Equipo:  $env:COMPUTERNAME"
Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" -and $_.InterfaceAlias -notmatch "vEthernet|WSL|Loopback" } |
    ForEach-Object { Write-Host "  IP:      $($_.IPAddress)  ($($_.InterfaceAlias))" }
