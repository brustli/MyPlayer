# Build MyPlayer standalone Go background media server (CGO_ENABLED=0, windowsgui)
param(
    [string]$GoExe = "C:\Program Files\Go\bin\go.exe",
    [string]$OutPath = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $RepoRoot "server"
if ([string]::IsNullOrWhiteSpace($OutPath)) {
    $OutPath = Join-Path $RepoRoot "dist\myplayer-server.exe"
}

if (-not (Test-Path -LiteralPath $GoExe)) {
    $found = Get-Command go -ErrorAction SilentlyContinue
    if ($found) {
        $GoExe = $found.Source
    } else {
        Write-Error "Go toolchain not found. Install Go 1.24+ or pass -GoExe."
        exit 1
    }
}

New-Item -ItemType Directory -Force (Split-Path -Parent $OutPath) | Out-Null

$env:CGO_ENABLED = "0"
$env:GOOS = "windows"
$env:GOARCH = "amd64"

Push-Location $ServerDir
try {
    & $GoExe build -ldflags "-H=windowsgui -s -w" -o $OutPath ./cmd/myplayer-server
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Get-Item -LiteralPath $OutPath | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
