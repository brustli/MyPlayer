# MyPlayer Mobile Server Windows Firewall Setup Script
# Allows inbound LAN access (Private profile) AND Tailscale mesh (100.64.0.0/10) on TCP port 9765.
# Run as Administrator: powershell -ExecutionPolicy Bypass -File .\scripts\setup-firewall.ps1

param(
    [int]$Port = 9765,
    [switch]$IncludePublic,
    [switch]$LANOnly,
    [switch]$NoPause
)

$ErrorActionPreference = "Stop"

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)
if (-not $isAdmin) {
    Write-Host "Requesting Administrator privileges to configure Windows Firewall..." -ForegroundColor Yellow
    $argList = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port"
    if ($IncludePublic) { $argList += " -IncludePublic" }
    if ($LANOnly) { $argList += " -LANOnly" }
    if ($NoPause) { $argList += " -NoPause" }
    Start-Process powershell -Verb RunAs -ArgumentList $argList -Wait
    exit 0
}

$RuleName = "MyPlayer Mobile Server (TCP $Port)"
$Existing = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
if ($Existing) {
    Remove-NetFirewallRule -DisplayName $RuleName
}

$Profiles = @("Private")
if ($IncludePublic) {
    $Profiles += "Public"
}

New-NetFirewallRule `
    -DisplayName $RuleName `
    -Direction Inbound `
    -Protocol TCP `
    -LocalPort $Port `
    -Action Allow `
    -Profile $Profiles `
    -Description "Allow Android phone on the local network to access MyPlayer Mobile Server." | Out-Null

Write-Host "Firewall rule created: $RuleName (Profile: $($Profiles -join ', '))" -ForegroundColor Green

if (-not $LANOnly) {
    $TsRuleName = "MyPlayer Mobile Server - Tailscale (TCP $Port)"
    $ExistingTs = Get-NetFirewallRule -DisplayName $TsRuleName -ErrorAction SilentlyContinue
    if ($ExistingTs) {
        Remove-NetFirewallRule -DisplayName $TsRuleName
    }
    New-NetFirewallRule `
        -DisplayName $TsRuleName `
        -Direction Inbound `
        -Protocol TCP `
        -LocalPort $Port `
        -Action Allow `
        -RemoteAddress "100.64.0.0/10" `
        -Profile Any `
        -Description "Allow encrypted Tailscale peer devices (100.64.0.0/10) to access MyPlayer Mobile Server remotely." | Out-Null
    Write-Host "Firewall rule created: $TsRuleName (RemoteAddress: 100.64.0.0/10, Profile: Any)" -ForegroundColor Green
}

Write-Host "MyPlayer Mobile Server port $Port is now reachable." -ForegroundColor Cyan
if (-not $NoPause) {
    Read-Host "Press Enter to close"
}
