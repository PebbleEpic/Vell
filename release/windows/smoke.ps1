param([Parameter(Mandatory=$true)][string]$Installer,
      [Parameter(Mandatory=$true)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version)
$ErrorActionPreference='Stop'
$exe=(Resolve-Path -LiteralPath $Installer).Path
$bin=Join-Path $env:LOCALAPPDATA 'Vell\bin'
$launcher=Join-Path $bin 'vell.exe'
$cmdLauncher=Join-Path $bin 'vell.cmd'
$originalProcessPath=$env:Path
# This test is for an isolated Windows build runner, never a user's machine.
if ((Test-Path -LiteralPath $launcher) -or (Test-Path -LiteralPath $cmdLauncher)) { throw 'Installer smoke test requires a fresh runner.' }
# CMD searches its current directory before PATH. Verify the installed launcher
# from an unrelated project directory, not the source checkout containing vell.cmd.
$work=Join-Path $env:RUNNER_TEMP ('Vell-Smoke-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
Push-Location -LiteralPath $work
try {
  $process=Start-Process -FilePath $exe -ArgumentList '/quiet' -Wait -PassThru -NoNewWindow
  if ($process.ExitCode -ne 0) { throw 'Self-extracting install failed.' }
  if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) { throw 'Managed launcher missing.' }
  if (-not (Test-Path -LiteralPath $cmdLauncher -PathType Leaf)) { throw 'Managed CMD shim missing.' }
  $meta=(Get-Item -LiteralPath $launcher).VersionInfo
  if ($meta.ProductName -ne 'Vell' -or $meta.CompanyName -ne 'Vell Project') { throw 'Native launcher metadata mismatch.' }
  $pe=[IO.File]::ReadAllBytes($launcher)
  if ($pe.Length -lt 64 -or $pe[0] -ne 77 -or $pe[1] -ne 90 -or [BitConverter]::ToUInt32($pe,[BitConverter]::ToInt32($pe,60)) -ne 17744) { throw 'Native launcher not an MZ/PE.' }
  $env:Path="$bin;$env:Path" 
  $resolved=Get-Command vell -ErrorAction Stop
  if ($resolved.Source -ne $launcher) { throw "Unexpected command resolution: $($resolved.Source)" }
  $reported= & vell version
  if ($LASTEXITCODE -ne 0 -or ($reported -join " ").Trim() -ne "vell $Version") { throw 'Installed Vell version mismatch.' }
  $where=cmd.exe /d /c "where vell"
  # WHERE enumerates matching files, not the shell's method of selecting
  # an executable. Both owned compatibility entrypoints must be discoverable;
  # test actual invocation separately (PowerShell resolves the native EXE above).
  if ($LASTEXITCODE -ne 0 -or @($where) -notcontains $launcher -or @($where) -notcontains $cmdLauncher -or @($where)[0] -notin @($launcher,$cmdLauncher)) { throw "CMD cannot find the managed launchers: $where" }
  $nativeReported=cmd.exe /d /c "vell.exe version"
  if ($LASTEXITCODE -ne 0 -or ($nativeReported -join " ").Trim() -ne "vell $Version") { throw 'Native EXE launch from CMD failed.' }
  $cmdReported=cmd.exe /d /c "vell version"
  if ($LASTEXITCODE -ne 0 -or ($cmdReported -join " ").Trim() -ne "vell $Version") { throw 'CMD launch failed.' }
  $shimReported= & $cmdLauncher version
  if ($LASTEXITCODE -ne 0 -or ($shimReported -join ' ').Trim() -ne "vell $Version") { throw 'CMD compatibility launch failed.' }
  # The CLI process itself must run as vell.exe (not a renamed batch file).
  # Temporarily redirect only the managed shim in the isolated CI runner to a
  # harmless Node fixture, verifying process lifetime, argv and exit status.
  $original=[IO.File]::ReadAllText($cmdLauncher)
  $probe=Join-Path $work 'launch.mjs'
  [IO.File]::WriteAllText($probe, 'import fs from "node:fs"; fs.writeFileSync(process.argv[2], JSON.stringify({args:process.argv.slice(3),parent:process.ppid})); setTimeout(()=>process.exit(23),1500);')
  $record=Join-Path $work 'argv.json'
  $node=(Get-Command node.exe).Source
  try {
    $replacement="@echo off`r`nrem Vell managed launcher v1`r`nsetlocal DisableDelayedExpansion`r`n`"$node`" `"$probe`" %*`r`nexit /b %errorlevel%`r`n"
    [IO.File]::WriteAllText($cmdLauncher,$replacement,[Text.Encoding]::ASCII)
    # Use the actual Process API, retaining its native handle before waiting.
    # PowerShell Start-Process -PassThru can return an object without an exit
    # code if the process exits before a handle is cached.
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName=$launcher
    $start.Arguments=('"'+$record+'" "two words" "literal&|%!"')
    $start.UseShellExecute=$false
    $start.RedirectStandardError=$true
    $start.RedirectStandardOutput=$true
    $nativeProcess=[System.Diagnostics.Process]::Start($start)
    $nativePid=$nativeProcess.Id
    $null=$nativeProcess.Handle
    if (-not (Get-Process -Id $nativePid -ErrorAction Stop).ProcessName.Equals('vell',[StringComparison]::OrdinalIgnoreCase)) { throw 'Native process identity mismatch.' }
    $nativeProcess.WaitForExit()
    $code=$nativeProcess.ExitCode
    $stdout=$nativeProcess.StandardOutput.ReadToEnd()
    $stderr=$nativeProcess.StandardError.ReadToEnd()
    $nativeProcess.Dispose()
    if ($code -ne 23) { throw "Native launcher did not propagate Node exit status: $code; stdout=$stdout; stderr=$stderr" }
    if (-not (Test-Path -LiteralPath $record)) { throw 'Native Node probe did not write evidence.' }
    $evidence=Get-Content -Raw -LiteralPath $record | ConvertFrom-Json
    if ($evidence.parent -ne $nativePid) { throw 'Node probe parent was not native Vell.' }
    $received=@($evidence.args)
    if ($received.Count -ne 2 -or $received[0] -ne 'two words' -or $received[1] -ne 'literal&|%!') { throw 'Native argv was corrupted.' }
  } finally { [IO.File]::WriteAllText($cmdLauncher,$original,[Text.Encoding]::ASCII) }
  & vell doctor
  if ($LASTEXITCODE -ne 0) { throw 'Installed Vell doctor failed.' }
  # Repeat installation of the same release to exercise ownership/idempotence.
  $again=Start-Process -FilePath $exe -ArgumentList '/quiet' -Wait -PassThru -NoNewWindow
  if ($again.ExitCode -ne 0) { throw 'Repeat installation failed.' }
} finally {
  try {
    $process=Start-Process -FilePath $exe -ArgumentList @('/quiet','/uninstall') -Wait -PassThru -NoNewWindow
    if ($process.ExitCode -ne 0) { throw 'Self-extracting uninstall failed.' }
    if ((Test-Path -LiteralPath $launcher) -or (Test-Path -LiteralPath $cmdLauncher) -or (Test-Path -LiteralPath ($launcher+'.vell-owner'))) { throw 'Managed launcher remained after uninstall.' }
  } finally {
    $env:Path=$originalProcessPath
    Pop-Location
    Remove-Item -LiteralPath $work -Recurse -Force
  }
}
$runtime=Join-Path $env:LOCALAPPDATA "Vell\releases\$Version\launch.mjs"
if (-not (Test-Path -LiteralPath $runtime -PathType Leaf)) { throw 'Uninstall removed installed release files unexpectedly.' }
Write-Output "Verified Vell $Version native Windows setup EXE: install, PowerShell/CMD launch, repeat install, uninstall, release preservation."
