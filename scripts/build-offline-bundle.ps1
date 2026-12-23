<#
.SYNOPSIS
  Arma el paquete de instalacion de iFASCADA para una PC SIN internet. Se corre en una PC con
  internet; el resultado se copia a un USB.

.DESCRIPTION
  Deja en -OutputRoot\ifascada-offline-<version> una carpeta autosuficiente:
    instalar.ps1, LEEME.md, version.json, SHA256SUMS.txt
    prerequisitos\  instaladores de Docker Desktop y WSL (descargados una vez y cacheados)
    central\        compose, migraciones, catalogo\*.sql y el .tar con TODAS las imagenes
    edge\           edge-agent.exe + edge-supervisor.exe (CRT estatico: no piden Visual C++)
    manual\         manual de operacion

  Se construye desde el arbol de trabajo actual. version.json registra el commit y si habia
  cambios sin commitear ("dirty"), para saber despues que codigo exacto se instalo.

.EXAMPLE
  .\scripts\build-offline-bundle.ps1 -EdgeCode th-mp01
#>
param(
    # Edges cuyo catalogo se exporta de la base local al paquete (catalogo\NN-<edge>.sql).
    [string[]]$EdgeCode = @(),
    [string]$OutputRoot = "dist\offline",
    [switch]$SinInstaladores,
    # Llave publica SSH que habilitar-ssh.ps1 autoriza en destino, para soporte remoto por la
    # red local. Sin ella, SSH queda solo con usuario y contrasena.
    [string]$LlaveSoporte = (Join-Path $env:USERPROFILE ".ssh\ifascada_destino.pub")
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

function Paso([string]$t) { Write-Host ""; Write-Host "==> $t" -ForegroundColor Cyan }
function Check([string]$msg) { if ($LASTEXITCODE -ne 0) { throw "$msg (exit $LASTEXITCODE)" } }

# Imagenes de terceros: las que ya usa el stack. Se guardan con el tag exacto que tienen aca,
# y version.json registra el id de cada una.
$terceros = [ordered]@{
    timescaledb = "timescale/timescaledb:latest-pg16"
    redis       = "redis:7-alpine"
    mosquitto   = "eclipse-mosquitto:2"
    seed        = "postgres:16-alpine"
}

$base = (Get-Content VERSION -Raw).Trim()
$sha = (git rev-parse --short HEAD).Trim()
$dirty = [bool](git status --porcelain --untracked-files=no)
$tag = "$base-$sha"
if ($dirty) { $tag = "$tag-local" }
$centralImg = "ifascada/central-server:$tag"
$webImg = "ifascada/web-ui-v2:$tag"

$outRoot = [IO.Path]::GetFullPath((Join-Path $repo $OutputRoot))
$pkg = Join-Path $outRoot "ifascada-offline-$tag"
$cache = Join-Path $outRoot "_descargas"
Write-Host "Version $tag -> $pkg"
if ($dirty) { Write-Host "  AVISO: hay cambios sin commitear; el paquete los incluye." -ForegroundColor Yellow }
if (Test-Path $pkg) { Remove-Item -Recurse -Force $pkg }
New-Item -ItemType Directory -Force -Path $pkg, $cache | Out-Null

# --- web ---------------------------------------------------------------------------------------
Paso "Compilando web-ui-v2"
Push-Location (Join-Path $repo "web-ui-v2")
try {
    npm run build; Check "npm run build fallo"
} finally { Pop-Location }
docker build -f web-ui-v2/Dockerfile -t $webImg .; Check "docker build web-ui-v2 fallo"

# --- central -----------------------------------------------------------------------------------
Paso "Compilando central-server (imagen Docker)"
docker build -f central-server/Dockerfile -t $centralImg .; Check "docker build central fallo"

# --- edge --------------------------------------------------------------------------------------
Paso "Compilando edge-agent y edge-supervisor (release, CRT estatico)"
# Directorio aparte: con RUSTFLAGS distintos cargo recompila todo, y asi no invalida target\release.
$edgeTarget = Join-Path $repo "target\offline"
$prevFlags = $env:RUSTFLAGS
$env:RUSTFLAGS = "-C target-feature=+crt-static"
try {
    cargo build --release -p edge-agent -p edge-supervisor --target-dir $edgeTarget; Check "cargo build fallo"
} finally { $env:RUSTFLAGS = $prevFlags }

# --- terceros ----------------------------------------------------------------------------------
Paso "Verificando imagenes de terceros"
foreach ($img in $terceros.Values) {
    docker image inspect $img *> $null
    if ($LASTEXITCODE -ne 0) { docker pull $img; Check "docker pull $img fallo" }
}

# --- armado ------------------------------------------------------------------------------------
Paso "Armando la carpeta"
$central = Join-Path $pkg "central"
New-Item -ItemType Directory -Force -Path (Join-Path $central "sql\migrations"), (Join-Path $central "scripts"),
    (Join-Path $central "config"), (Join-Path $central "catalogo"), (Join-Path $central "imagenes"),
    (Join-Path $pkg "edge"), (Join-Path $pkg "manual"), (Join-Path $pkg "prerequisitos") | Out-Null

Copy-Item deploy\offline\instalar.ps1, deploy\offline\habilitar-ssh.ps1, deploy\offline\LEEME.md $pkg
if (Test-Path $LlaveSoporte) {
    New-Item -ItemType Directory -Force -Path (Join-Path $pkg "soporte") | Out-Null
    Copy-Item $LlaveSoporte (Join-Path $pkg "soporte\acceso-ssh.pub")
}
Copy-Item deploy\offline\docker-compose.yml, deploy\offline\respaldar-base.ps1 $central
Copy-Item crates\central-server\migrations\*.sql (Join-Path $central "sql\migrations")
Copy-Item deploy\offline\catalogo-LEEME.txt (Join-Path $central "catalogo\LEEME.txt")

# Los scripts que corren DENTRO de Linux tienen que ir con LF: un CRLF de un checkout de
# Windows rompe `sh` con errores raros (paso en la .193 con db-seed.sh pese a .gitattributes).
$utf8 = New-Object Text.UTF8Encoding($false)
foreach ($par in @(@("docker\db-seed.sh", "scripts\db-seed.sh"), @("docker\mosquitto\mosquitto.conf", "config\mosquitto.conf"))) {
    $txt = [IO.File]::ReadAllText((Join-Path $repo $par[0])) -replace "`r`n", "`n"
    [IO.File]::WriteAllText((Join-Path $central $par[1]), $txt, $utf8)
}

$n = 10
foreach ($code in $EdgeCode) {
    & (Join-Path $repo "scripts\export-edge-catalog.ps1") -EdgeCode $code -OutFile (Join-Path $central "catalogo\$n-$code.sql")
    $n += 10
}

# Edge: mismo layout que deploy\edge-1.0.0-runtime, para que install-edge.ps1 funcione tal cual.
$edge = Join-Path $pkg "edge"
New-Item -ItemType Directory -Force -Path (Join-Path $edge "config"), (Join-Path $edge "scripts") | Out-Null
Copy-Item deploy\edge-1.0.0-runtime\config\bootstrap.example.json, deploy\edge-1.0.0-runtime\config\edge.env.example (Join-Path $edge "config")
Copy-Item deploy\edge-1.0.0-runtime\scripts\install-edge.ps1, deploy\edge-1.0.0-runtime\scripts\uninstall-edge.ps1,
    deploy\edge-1.0.0-runtime\scripts\update-edge.ps1, deploy\edge-1.0.0-runtime\scripts\update-edge-endpoints.ps1 (Join-Path $edge "scripts")
& (Join-Path $repo "deploy\edge-1.0.0-runtime\scripts\build-edge-package.ps1") -OutputRoot $edge `
    -BinaryPath (Join-Path $edgeTarget "release\edge-agent.exe") -SupervisorPath (Join-Path $edgeTarget "release\edge-supervisor.exe")

Copy-Item deploy\manuales\manual-operacion-ifascada.pdf (Join-Path $pkg "manual")

# --- version.json ------------------------------------------------------------------------------
$images = [ordered]@{ central = $centralImg; web_ui = $webImg }
foreach ($k in $terceros.Keys) { $images[$k] = $terceros[$k] }
$ids = [ordered]@{}
foreach ($k in $images.Keys) { $ids[$k] = (docker image inspect $images[$k] --format "{{.Id}}").Trim() }
$meta = [ordered]@{
    version    = $tag
    git_commit = (git rev-parse HEAD).Trim()
    dirty      = $dirty
    built_at   = (Get-Date).ToString("yyyy-MM-dd HH:mm")
    images     = $images
    image_ids  = $ids
}
[IO.File]::WriteAllText((Join-Path $pkg "version.json"), ($meta | ConvertTo-Json -Depth 4), $utf8)

# --- imagenes ----------------------------------------------------------------------------------
Paso "Guardando imagenes en un .tar (tarda unos minutos)"
docker save -o (Join-Path $central "imagenes\ifascada-imagenes.tar") @($images.Values); Check "docker save fallo"

# --- instaladores ------------------------------------------------------------------------------
if (-not $SinInstaladores) {
    Paso "Instaladores de Docker Desktop y WSL"
    $dd = Join-Path $cache "DockerDesktopInstaller.exe"
    if (-not (Test-Path $dd)) {
        curl.exe -fL -o $dd "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe"; Check "descarga Docker Desktop fallo"
    }
    $rel = Invoke-RestMethod "https://api.github.com/repos/microsoft/WSL/releases/latest" -Headers @{ "User-Agent" = "ifascada-build" }
    $asset = $rel.assets | Where-Object { $_.name -match '\.x64\.msi$' } | Select-Object -First 1
    if ($null -eq $asset) { throw "No se encontro el .msi x64 de WSL en la ultima release." }
    $wsl = Join-Path $cache $asset.name
    if (-not (Test-Path $wsl)) {
        curl.exe -fL -o $wsl $asset.browser_download_url; Check "descarga WSL fallo"
    }
    # OpenSSH para soporte remoto (habilitar-ssh.ps1). Todas las releases de este proyecto se
    # llaman "Preview"/"Beta": es su convencion de nombres, no son versiones de prueba.
    $relSsh = Invoke-RestMethod "https://api.github.com/repos/PowerShell/Win32-OpenSSH/releases/latest" -Headers @{ "User-Agent" = "ifascada-build" }
    $assetSsh = $relSsh.assets | Where-Object { $_.name -match '^OpenSSH-Win64-.*\.msi$' } | Select-Object -First 1
    if ($null -eq $assetSsh) { throw "No se encontro el .msi Win64 de OpenSSH en la ultima release." }
    $sshMsi = Join-Path $cache $assetSsh.name
    if (-not (Test-Path $sshMsi)) {
        curl.exe -fL -o $sshMsi $assetSsh.browser_download_url; Check "descarga OpenSSH fallo"
    }
    if ((Get-AuthenticodeSignature $sshMsi).Status -ne "Valid") { throw "La firma de $sshMsi no es valida." }
    Copy-Item $dd, $wsl, $sshMsi (Join-Path $pkg "prerequisitos")
}

# --- sumas -------------------------------------------------------------------------------------
Paso "Calculando SHA256SUMS.txt"
$lineas = Get-ChildItem $pkg -Recurse -File | Where-Object { $_.Name -ne "SHA256SUMS.txt" } | Sort-Object FullName | ForEach-Object {
    $rel = $_.FullName.Substring($pkg.Length + 1)
    "{0}  {1}" -f (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant(), $rel
}
[IO.File]::WriteAllText((Join-Path $pkg "SHA256SUMS.txt"), (($lineas -join "`n") + "`n"), $utf8)

$gb = [math]::Round(((Get-ChildItem $pkg -Recurse -File | Measure-Object Length -Sum).Sum) / 1GB, 2)
Write-Host ""
Write-Host "Paquete listo: $pkg ($gb GB)" -ForegroundColor Green
