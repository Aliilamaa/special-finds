$ErrorActionPreference = 'Stop'
$names = @('R2_ACCOUNT_ID', 'R2_STAGING_BUCKET_NAME', 'R2_STAGING_ACCESS_KEY_ID', 'R2_STAGING_SECRET_ACCESS_KEY')
$saved = @{}
foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$secureValues = @()

function Convert-SecureInputToPlainText([securestring]$Value) {
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

try {
  $env:R2_ACCOUNT_ID = Read-Host 'Cloudflare account ID'
  $env:R2_STAGING_BUCKET_NAME = 'special-finds-media-quarantine-production'
  foreach ($name in @('R2_STAGING_ACCESS_KEY_ID', 'R2_STAGING_SECRET_ACCESS_KEY')) {
    $secure = Read-Host $name -AsSecureString
    $secureValues += $secure
    [Environment]::SetEnvironmentVariable($name, (Convert-SecureInputToPlainText $secure), 'Process')
  }
  node scripts/verify-r2-quarantine.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Quarantine R2 verification failed.' }
} finally {
  foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
  foreach ($secure in $secureValues) { $secure.Dispose() }
}
