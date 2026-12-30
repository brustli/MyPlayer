param([Parameter(Mandatory=$true)][int]$OwnedProcessId)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MyPlayerInspect {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr handle, out Rect rect);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr handle, out Rect rect);
    [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetStyle(IntPtr handle, int index);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
}
'@
$ownedProcess = Get-Process -Id $OwnedProcessId
$ownedProcess.Refresh()
$handle = $ownedProcess.MainWindowHandle
if ($handle -eq [IntPtr]::Zero) { throw 'Owned mpv window not ready' }
$outer = New-Object MyPlayerInspect+Rect
$client = New-Object MyPlayerInspect+Rect
[void][MyPlayerInspect]::GetWindowRect($handle, [ref]$outer)
[void][MyPlayerInspect]::GetClientRect($handle, [ref]$client)
[PSCustomObject]@{
    width = $outer.Right - $outer.Left
    height = $outer.Bottom - $outer.Top
    clientWidth = $client.Right - $client.Left
    clientHeight = $client.Bottom - $client.Top
    ontop = ($([MyPlayerInspect]::GetStyle($handle, -20).ToInt64()) -band 8) -ne 0
    visible = [MyPlayerInspect]::IsWindowVisible($handle)
} | ConvertTo-Json -Compress
