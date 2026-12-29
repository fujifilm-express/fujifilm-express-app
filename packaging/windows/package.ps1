<#
.SYNOPSIS
  Compila y empaqueta Fuji Companion para Windows x64.

.DESCRIPTION
  Deja en dist\release:
    fuji-companion-<versión>-windows-x64-setup.exe      instalador por usuario (NSIS), sin permisos de administrador
    fuji-companion-<versión>-windows-x64-portable.zip   el ejecutable suelto

  El ejecutable lleva dentro el runtime de C (+crt-static), así que no hace falta instalar Visual C++.
  Al final instala, abre, actualiza y desinstala el resultado en una carpeta temporal.
  Necesita Rust con el toolchain de MSVC, el SDK de Windows y NSIS.

.EXAMPLE
  pwsh packaging/windows/package.ps1
#>
param([switch] $SkipBuild, [switch] $SkipSmoke)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Target = 'x86_64-pc-windows-msvc'

function Invoke-Native([string] $What, [scriptblock] $Block) {
  Write-Output "==> $What"
  & $Block
  if ($LASTEXITCODE -ne 0) { throw "$What ha fallado con el código $LASTEXITCODE" }
}

# La versión vive en un solo sitio: [workspace.package] de Cargo.toml.
$Version = $null; $inPkg = $false
foreach ($line in Get-Content (Join-Path $Root 'Cargo.toml')) {
  if ($line -match '^\s*\[') { $inPkg = ($line.Trim() -eq '[workspace.package]'); continue }
  if ($inPkg -and $line -match '^\s*version\s*=\s*"([^"]+)"') { $Version = $Matches[1]; break }
}
if (-not $Version) { throw 'No encuentro la versión en Cargo.toml' }
Write-Output "Fuji Companion $Version ($Target)"

$TargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $Root 'target' }
$Dist = Join-Path $Root 'dist\release'
New-Item -ItemType Directory -Force -Path $Dist | Out-Null

if (-not $SkipBuild) {
  $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS = '-C target-feature=+crt-static'
  Push-Location $Root
  try { Invoke-Native 'cargo build' { cargo build --release --locked -p fuji-companion --target $Target } } finally { Pop-Location }
}
$Exe = Join-Path $TargetDir "$Target\release\fuji-companion.exe"
$Name = "fuji-companion-$Version-windows-x64"

# ---- portable ----------------------------------------------------------------------------------
$Stage = Join-Path $TargetDir "package\$Name"
Remove-Item -Recurse -Force $Stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $Stage | Out-Null
Copy-Item $Exe (Join-Path $Stage 'Fuji Companion.exe')
Copy-Item (Join-Path $Root 'README.md') $Stage
Compress-Archive -Force -Path $Stage -DestinationPath (Join-Path $Dist "$Name-portable.zip")

# ---- instalador --------------------------------------------------------------------------------
$makensis = (Get-Command makensis -ErrorAction SilentlyContinue).Source
if (-not $makensis) { $makensis = "${env:ProgramFiles(x86)}\NSIS\makensis.exe" }
if (-not (Test-Path $makensis)) { throw 'No encuentro NSIS (makensis). Instálalo con: winget install NSIS.NSIS' }
$Setup = Join-Path $Dist "$Name-setup.exe"
Invoke-Native 'makensis' {
  & $makensis -V2 "-DVERSION=$Version" "-DEXE=$Exe" "-DICON=$(Join-Path $Root 'assets\app-icon\icon.ico')" `
    "-DOUT=$Setup" (Join-Path $PSScriptRoot 'installer.nsi')
}

# ---- prueba ------------------------------------------------------------------------------------
if (-not $SkipSmoke) {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\FujiCompanion'
  # El desinstalador comparte clave y accesos directos: no se prueba encima de una instalación real.
  if (Test-Path $key) { throw 'Fuji Companion ya está instalado en este equipo. Usa -SkipSmoke' }
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) "fuji-$([guid]::NewGuid().ToString('N'))"
  $app = Join-Path $tmp 'app'
  New-Item -ItemType Directory -Path $tmp | Out-Null
  Write-Output '==> instalar, abrir, actualizar y desinstalar'
  # /D va al final y sin comillas: así lo pide NSIS.
  $p = Start-Process $Setup -ArgumentList '/S', "/D=$app" -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "El instalador ha terminado con el código $($p.ExitCode)" }
  if ((Get-ItemProperty $key).DisplayVersion -ne $Version) { throw 'La versión registrada no coincide' }
  $env:FUJI_DATA = Join-Path $tmp 'datos'
  New-Item -ItemType Directory -Path $env:FUJI_DATA | Out-Null
  function Wait-Window($Process) {
    $title = ''
    for ($i = 0; $i -lt 60 -and $title -ne "Fuji Companion $Version"; $i++) {
      Start-Sleep -Milliseconds 500
      $Process.Refresh()
      if ($Process.HasExited) { throw "La app se ha cerrado sola con el código $($Process.ExitCode)" }
      $title = $Process.MainWindowTitle
    }
    if ($title -ne "Fuji Companion $Version") { throw "La ventana no ha aparecido (título: '$title')" }
  }
  $exePath = Join-Path $app 'Fuji Companion.exe'
  $run = Start-Process $exePath -PassThru
  try {
    Wait-Window $run
    if (-not (Test-Path (Join-Path $env:FUJI_DATA 'library.db'))) { throw 'No se ha creado la biblioteca' }
    # Como en una actualización: el instalador arranca con la app abierta, espera a que se cierre y la vuelve a abrir.
    $p = Start-Process $Setup -ArgumentList '/S', '/ABRIR', "/D=$app" -PassThru
    Start-Sleep -Seconds 3
    if ($p.HasExited) { throw 'El instalador no ha esperado a que la app se cierre' }
    $null = $run.CloseMainWindow()
    if (-not $p.WaitForExit(40000)) { $p.Kill(); throw 'La actualización no ha terminado' }
    if ($p.ExitCode -ne 0) { throw "La actualización ha terminado con el código $($p.ExitCode)" }
    if (-not $run.WaitForExit(10000)) { throw 'La app antigua sigue abierta' }
    Start-Sleep -Seconds 1
    $run = Get-Process 'Fuji Companion' -ErrorAction SilentlyContinue | Where-Object Path -eq $exePath | Select-Object -First 1
    if (-not $run) { throw 'La app no se ha vuelto a abrir' }
    $null = $run.Handle
    Wait-Window $run
  } finally {
    if ($run -and -not $run.HasExited) { $null = $run.CloseMainWindow(); if (-not $run.WaitForExit(10000)) { $run.Kill(); $run.WaitForExit() } }
    Remove-Item Env:FUJI_DATA
  }
  # _?= hace que el desinstalador no se copie a otra carpeta, y así se puede esperar a que acabe.
  $p = Start-Process (Join-Path $app 'Desinstalar.exe') -ArgumentList '/S', "_?=$app" -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "El desinstalador ha terminado con el código $($p.ExitCode)" }
  if ((Test-Path $key) -or (Test-Path (Join-Path $app 'Fuji Companion.exe'))) { throw 'El desinstalador ha dejado restos' }
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  Write-Output 'Correcto'
}
Get-ChildItem $Dist | Format-Table Name, Length
