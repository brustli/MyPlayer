param([Parameter(Mandatory=$true)][int]$OwnedProcessId)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MyPlayerWindow {
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr handle);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr handle, int command);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);
}
'@
$ownedProcess = Get-Process -Id $OwnedProcessId -ErrorAction Stop
$ownedProcess.Refresh()
$ownedHandle = $ownedProcess.MainWindowHandle
if ($ownedHandle -eq [IntPtr]::Zero) { exit 0 }
if ([MyPlayerWindow]::IsIconic($ownedHandle)) { [void][MyPlayerWindow]::ShowWindowAsync($ownedHandle, 9) }
[void][MyPlayerWindow]::SetForegroundWindow($ownedHandle)
