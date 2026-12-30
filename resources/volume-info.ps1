param([string]$TargetPath,[string]$VolumeId,[string]$RelativePath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MyPlayerVolume {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 public static extern bool GetVolumePathName(string path, StringBuilder root, int length);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 public static extern bool GetVolumeNameForVolumeMountPoint(string root, StringBuilder name, int length);
}
'@
function Read-Volume([string]$Value) {
  $mount = [System.Text.StringBuilder]::new(1024)
  $guid = [System.Text.StringBuilder]::new(1024)
  if (-not [MyPlayerVolume]::GetVolumePathName($Value,$mount,$mount.Capacity)) { return $null }
  if (-not [MyPlayerVolume]::GetVolumeNameForVolumeMountPoint($mount.ToString(),$guid,$guid.Capacity)) { return $null }
  return @{ guid=$guid.ToString(); mount=$mount.ToString() }
}
if ($TargetPath) {
  $value = Read-Volume $TargetPath
  if ($value) { $value | ConvertTo-Json -Compress } else { 'null' }
} elseif ($VolumeId) {
  $found = @()
  foreach ($drive in [System.IO.Directory]::GetLogicalDrives()) {
    $value = Read-Volume $drive
    if ($value -and $value.guid -eq $VolumeId) {
      $candidate = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($value.mount,$RelativePath))
      if ($candidate.StartsWith($value.mount,[System.StringComparison]::OrdinalIgnoreCase) -and [System.IO.Directory]::Exists($candidate)) { $found += $candidate }
    }
  }
  ConvertTo-Json -Compress -InputObject @($found)
}
