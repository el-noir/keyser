# Installs ah on Windows: downloads the one-file program from the latest release, checks it against the release's
# SHA256SUMS, and puts it in %LOCALAPPDATA%\Programs\ah. Nothing else is installed and no administrator is needed.
#   irm https://raw.githubusercontent.com/el-noir/agent-harness/main/install.ps1 | iex
# Settings (environment): AH_VERSION (a release tag, default the latest), AH_INSTALL_DIR, AH_NO_PATH=1 to leave PATH alone.
# Works in Windows PowerShell 5.1 and PowerShell 7.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$repo = "el-noir/agent-harness"
$dir = if ($env:AH_INSTALL_DIR) { $env:AH_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\ah" }
$base = if ($env:AH_RELEASE_URL) { $env:AH_RELEASE_URL }
  elseif ($env:AH_VERSION) { "https://github.com/$repo/releases/download/$($env:AH_VERSION)" }
  else { "https://github.com/$repo/releases/latest/download" }

$cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
# Windows on Arm runs the x64 program through its built-in emulation.
if ($cpu -ne "AMD64" -and $cpu -ne "ARM64") { throw "install: unsupported CPU $cpu" }
$archive = "ah-windows-x64.zip"

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("ah-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force $tmp | Out-Null
try {
  Write-Host "install: downloading $archive"
  Invoke-WebRequest -UseBasicParsing -Uri "$base/$archive" -OutFile (Join-Path $tmp $archive)
  Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile (Join-Path $tmp "SHA256SUMS")

  $want = $null
  foreach ($line in Get-Content (Join-Path $tmp "SHA256SUMS")) {
    $parts = $line -split "\s+", 2
    if ($parts.Count -eq 2 -and $parts[1].Trim() -eq $archive) { $want = $parts[0].Trim() }
  }
  if (-not $want) { throw "install: the release has no checksum for $archive" }
  $got = (Get-FileHash -Algorithm SHA256 (Join-Path $tmp $archive)).Hash
  if ($got -ne $want) { throw "install: the download does not match its checksum. Nothing was installed." }

  Expand-Archive -Path (Join-Path $tmp $archive) -DestinationPath $tmp -Force
  New-Item -ItemType Directory -Force $dir | Out-Null
  $program = Join-Path $dir "ah.exe"
  # A running program cannot be overwritten on Windows, but it can be renamed out of the way.
  if (Test-Path $program) {
    $old = Join-Path $dir ("ah.old-" + [Guid]::NewGuid().ToString("N") + ".exe")
    Move-Item $program $old
    Remove-Item $old -ErrorAction SilentlyContinue
  }
  Move-Item (Join-Path $tmp "ah.exe") $program
  Get-ChildItem $dir -Filter "ah.old-*.exe" -ErrorAction SilentlyContinue | Remove-Item -ErrorAction SilentlyContinue
  $version = & $program --version
  Write-Host "install: $version is at $program"

  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $onPath = ($userPath -split ";" | Where-Object { $_.TrimEnd("\") -ieq $dir.TrimEnd("\") }).Count -gt 0
  if ($onPath) { Write-Host "Run: ah" }
  elseif ($env:AH_NO_PATH -eq "1") { Write-Host "Run it with: $program" }
  else {
    $joined = if ($userPath) { $userPath.TrimEnd(";") + ";" + $dir } else { $dir }
    [Environment]::SetEnvironmentVariable("Path", $joined, "User")
    $env:Path = $env:Path + ";" + $dir
    Write-Host "Added $dir to your PATH. Open a new terminal, then run: ah"
  }
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
