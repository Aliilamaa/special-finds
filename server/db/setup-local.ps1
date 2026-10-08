param(
  [string]$PsqlPath = 'C:\Program Files\PostgreSQL\18\bin\psql.exe'
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $PsqlPath)) {
  $command = Get-Command psql -ErrorAction SilentlyContinue
  if (-not $command) {
    throw 'psql was not found. Install PostgreSQL 18 or pass -PsqlPath with its full path.'
  }
  $PsqlPath = $command.Source
}

$setupFile = Join-Path $PSScriptRoot 'setup-local.sql'
Write-Host 'PostgreSQL will ask for the local postgres password and then hidden passwords for sf_dev and sf_test.'
Write-Host 'Enter passwords only at those terminal prompts; this script never stores them.'

& $PsqlPath -X -W -U postgres -d postgres -v ON_ERROR_STOP=1 -f $setupFile
if ($LASTEXITCODE -ne 0) {
  throw "PostgreSQL setup failed with exit code $LASTEXITCODE."
}
