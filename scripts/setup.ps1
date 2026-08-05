param(
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'
$skillRoot = Split-Path -Parent $PSScriptRoot
$templatePath = Join-Path $skillRoot 'config.example.json'

if (-not (Test-Path -LiteralPath $ConfigPath)) {
    $parent = Split-Path -Parent $ConfigPath
    if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    Copy-Item -LiteralPath $templatePath -Destination $ConfigPath
    Write-Output "Created local config: $ConfigPath"
    Write-Output 'Edit profile_dir and data_dir, then run login.ps1.'
} else {
    Write-Output "Local config already exists: $ConfigPath"
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js 20 or later is required. Install Node.js, then run npm install in the skill directory.' }
Write-Output "Node: $(& $node.Source --version)"

if (-not (Test-Path -LiteralPath (Join-Path $skillRoot 'node_modules\playwright-core'))) {
    Write-Warning 'Dependencies are not installed. Run npm install in the skill directory before login or sync.'
}
