$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
& npm.cmd ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed" }
& node build.mjs
if ($LASTEXITCODE -ne 0) { throw "TUI build failed" }
& node dist/vell.mjs version
