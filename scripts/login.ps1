param(
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'
$syncScript = Join-Path $PSScriptRoot 'sync-saved-collection.mjs'

& node $syncScript --config $ConfigPath --login
if ($LASTEXITCODE -ne 0) { throw "Douyin login session setup failed with exit code $LASTEXITCODE." }
