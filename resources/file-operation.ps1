$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -TypeDefinition ([System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'file-operation.cs'),[System.Text.Encoding]::UTF8))
  $request = [Console]::ReadLine() | ConvertFrom-Json
  [MyPlayerFileOperation]::Report = [Action[string,string,string,long]] {
    param($stage, $identity, $hash, $done)
    [Console]::WriteLine((@{event='stage';stage=$stage;identity=$identity;hash=$hash;done=$done} | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
    if ([Console]::ReadLine() -ne 'ack') { throw 'Operation journal was not acknowledged; stopped' }
  }
  switch ($request.mode) {
    'probe' { $value = [MyPlayerFileOperation]::Probe($request.source) }
    'directory' { $value = [MyPlayerFileOperation]::ProbeDirectory($request.source) }
    'inspect' { $value = [MyPlayerFileOperation]::Inspect($request.source) }
    'move' { $value = [MyPlayerFileOperation]::Move($request.source,$request.target,$request.identity,$request.stamp,$request.parentIdentity) }
    'copy' { $value = [MyPlayerFileOperation]::CopyCommit($request.source,$request.target,$request.temporary,$request.identity,$request.stamp,$request.parentIdentity) }
    'finish' { $value = [MyPlayerFileOperation]::FinishMove($request.source,$request.target,$request.identity,$request.stamp,$request.targetIdentity,$request.hash) }
    default { throw 'Unknown file operation' }
  }
  [Console]::WriteLine((@{event='result';value=$value} | ConvertTo-Json -Depth 5 -Compress))
} catch {
  [Console]::WriteLine((@{event='error';error=$_.Exception.Message} | ConvertTo-Json -Compress))
  exit 1
}
