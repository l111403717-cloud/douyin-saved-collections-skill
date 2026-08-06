param(
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Config not found: $ConfigPath" }
$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding utf8 | ConvertFrom-Json
$runtimeDir = Join-Path ([IO.Path]::GetFullPath([string]$config.data_dir)) 'runtime'
$statePath = Join-Path $runtimeDir 'saved-collections-sync.json'
$lockPath = Join-Path $runtimeDir 'saved-collections-sync.lock'
$lock = if (Test-Path -LiteralPath $lockPath) { try { Get-Content -LiteralPath $lockPath -Raw -Encoding utf8 | ConvertFrom-Json } catch { $null } } else { $null }
$lockProcessAlive = $false
if ($lock -and $lock.process_id) {
    $lockProcessAlive = $null -ne (Get-Process -Id ([int]$lock.process_id) -ErrorAction SilentlyContinue)
}

[pscustomobject]@{
    state_path = $statePath
    state = if (Test-Path -LiteralPath $statePath) { Get-Content -LiteralPath $statePath -Raw -Encoding utf8 | ConvertFrom-Json } else { $null }
    lock_path = $lockPath
    lock_present = Test-Path -LiteralPath $lockPath
    lock_process_id = if ($lock) { $lock.process_id } else { $null }
    lock_process_alive = $lockProcessAlive
    lock_age_minutes = if (Test-Path -LiteralPath $lockPath) { [math]::Round(((Get-Date) - (Get-Item -LiteralPath $lockPath).LastWriteTime).TotalMinutes, 1) } else { $null }
} | ConvertTo-Json -Depth 14
