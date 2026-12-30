# Sets up keyser from this source tree on Windows: fetches Bun if it is missing, installs dependencies and puts `keyser`
# on your PATH. Safe to run again. Works in Windows PowerShell 5.1 and PowerShell 7.
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1
param(
  # Leave PATH alone.
  [switch]$NoPath
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$BunVersion = "1.4.5"
$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $root "packages\cli\bin"
$keyser = Join-Path $bin "keyser.cmd"

$bun = Join-Path $root ".bun\bin\bun.exe"
if (-not (Test-Path $bun)) {
  $onPath = Get-Command bun -ErrorAction SilentlyContinue
  if ($onPath) {
    $bun = $onPath.Source
  } else {
    if (-not [Environment]::Is64BitOperatingSystem) { throw "install: Bun needs 64-bit Windows." }
    # Windows on ARM runs the x64 build.
    $target = "bun-windows-x64"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("keyser-install-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
      Write-Host "install: downloading Bun $BunVersion ($target)"
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
      $zip = Join-Path $tmp "bun.zip"
      Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/oven-sh/bun/releases/download/bun-v$BunVersion/$target.zip" -OutFile $zip
      Expand-Archive -Path $zip -DestinationPath $tmp
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $bun) | Out-Null
      Move-Item -Force (Join-Path $tmp "$target\bun.exe") $bun
    } finally {
      Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
    }
  }
}

Push-Location $root
try {
  & $bun install --production --frozen-lockfile
  if ($LASTEXITCODE -ne 0) { throw "install: bun install failed." }
} finally {
  Pop-Location
}
& $keyser --help | Out-Null
if ($LASTEXITCODE -ne 0) { throw "install: keyser did not start." }

if (-not $NoPath) {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $entries = @()
  if ($userPath) { $entries = $userPath.Split(";") | Where-Object { $_ } }
  if ($entries -notcontains $bin) {
    [Environment]::SetEnvironmentVariable("Path", (($entries + $bin) -join ";"), "User")
    Write-Host "install: added $bin to your PATH. Open a new terminal to use it."
  }
  if (($env:Path.Split(";")) -notcontains $bin) { $env:Path = "$env:Path;$bin" }
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "install: Git for Windows was not found. keyser works without it by running commands in PowerShell, but it works best with Git Bash: https://git-scm.com/download/win"
}
Write-Host "install: ready. Run: keyser"
