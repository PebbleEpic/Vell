param([Parameter(Mandatory=$true)][string]$Installer,
      [Parameter(Mandatory=$true)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version)
$ErrorActionPreference='Stop'
$exe=(Resolve-Path -LiteralPath $Installer).Path
$bin=Join-Path $env:LOCALAPPDATA 'Vell\bin'
$launcher=Join-Path $bin 'vell.cmd'
$originalProcessPath=$env:Path
# This test is for an isolated Windows build runner, never a user's machine.
if (Test-Path -LiteralPath $launcher) { throw 'Installer smoke test requires a fresh runner.' }
try {
  $process=Start-Process -FilePath $exe -ArgumentList '/quiet' -Wait -PassThru -NoNewWindow
  if ($process.ExitCode -ne 0) { throw 'Self-extracting install failed.' }
  if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) { throw 'Managed launcher missing.' }
  $env:Path="$bin;$env:Path"
  $resolved=Get-Command vell -ErrorAction Stop
  if ($resolved.Source -ne $launcher) { throw "Unexpected command resolution: $($resolved.Source)" }
  $reported= & vell version
  if ($LASTEXITCODE -ne 0 -or ($reported -join " ").Trim() -ne "vell $Version") { throw 'Installed Vell version mismatch.' }
  cmd.exe /d /c "vell version"
  if ($LASTEXITCODE -ne 0) { throw 'CMD launch failed.' }
  & vell doctor
  if ($LASTEXITCODE -ne 0) { throw 'Installed Vell doctor failed.' }
  # Repeat installation of the same release to exercise ownership/idempotence.
  $again=Start-Process -FilePath $exe -ArgumentList '/quiet' -Wait -PassThru -NoNewWindow
  if ($again.ExitCode -ne 0) { throw 'Repeat installation failed.' }
} finally {
  $process=Start-Process -FilePath $exe -ArgumentList @('/quiet','/uninstall') -Wait -PassThru -NoNewWindow
  $env:Path=$originalProcessPath
  if ($process.ExitCode -ne 0) { throw 'Self-extracting uninstall failed.' }
  if (Test-Path -LiteralPath $launcher) { throw 'Managed launcher remained after uninstall.' }
}
$runtime=Join-Path $env:LOCALAPPDATA "Vell\releases\$Version\launch.mjs"
if (-not (Test-Path -LiteralPath $runtime -PathType Leaf)) { throw 'Uninstall removed installed release files unexpectedly.' }
Write-Output "Verified Vell $Version native Windows setup EXE: install, PowerShell/CMD launch, repeat install, uninstall, release preservation."
