param(
  [Parameter(Mandatory=$true)][string]$SetupZip,
  [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$Sha256,
  [Parameter(Mandatory=$true)][string]$Output
)
$ErrorActionPreference = 'Stop'
$zip = (Resolve-Path -LiteralPath $SetupZip).Path
$actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $Sha256.ToLowerInvariant()) { throw 'Setup ZIP digest mismatch.' }
if ((Get-Item -LiteralPath $zip).Length -gt 512MB) { throw 'Setup ZIP too large.' }
$out = [IO.Path]::GetFullPath($Output)
if (Test-Path -LiteralPath $out) { throw 'Refusing to overwrite existing installer.' }
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) { throw 'Windows .NET Framework compiler not found.' }
$source = Join-Path $PSScriptRoot 'Installer.cs'
$manifest = Join-Path $PSScriptRoot 'app.manifest'
$icon = Join-Path $PSScriptRoot '..\..\assets\vell-mark.ico'
$temp = Join-Path ([IO.Path]::GetTempPath()) ('Vell-Build-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($temp) | Out-Null
try {
  $hashFile = Join-Path $temp 'payload.sha256'
  [IO.File]::WriteAllText($hashFile, $actual, [Text.Encoding]::ASCII)
  # Compile Vell's console launcher separately, with its own identity/manifest.
  $launcher = Join-Path $temp 'vell.exe'
  $launcherSource = Join-Path $PSScriptRoot 'Launcher.cs'
  $launcherManifest = Join-Path $PSScriptRoot 'launcher.manifest'
  & $csc '/nologo' '/target:exe' '/platform:anycpu' '/optimize+' '/langversion:5' "/win32manifest:$launcherManifest" "/win32icon:$icon" "/out:$launcher" $launcherSource
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $launcher -PathType Leaf)) { throw 'Native Vell launcher compilation failed.' }
  # Native compiler embeds the complete verified User-Setup ZIP as a resource.
  $exe = Join-Path $temp 'Vell-Setup.exe'
  $arguments = @(
    '/nologo', '/target:exe', '/platform:anycpu', '/optimize+', '/langversion:5',
    '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.IO.Compression.dll',
    "/win32manifest:$manifest", "/win32icon:$icon", "/out:$exe",
    "/resource:$zip,payload.zip", "/resource:$hashFile,payload.sha256", "/resource:$launcher,vell.exe", $source
  )
  & $csc @arguments
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Native installer compilation failed.' }
  $reader = [IO.File]::OpenRead($exe)
  try {
    if ($reader.ReadByte() -ne 77 -or $reader.ReadByte() -ne 90) { throw 'Installer is not an MZ/PE executable.' }
  } finally { $reader.Dispose() }
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out)) | Out-Null
  [IO.File]::Copy($exe, $out, $false)
  Write-Output ((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($out))
} finally { Remove-Item -LiteralPath $temp -Recurse -Force }
