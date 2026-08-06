param(
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'
$syncScript = Join-Path $PSScriptRoot 'sync-saved-collection.mjs'
$validator = Join-Path $PSScriptRoot 'validate-config.mjs'
$runState = $null

function Write-AtomicJson([string]$Path, [object]$Value) {
    $directory = Split-Path -Parent $Path
    New-Item -ItemType Directory -Force -Path $directory | Out-Null
    $temporaryPath = Join-Path $directory (".$([IO.Path]::GetFileName($Path)).$([guid]::NewGuid().ToString('N')).tmp")
    $json = $Value | ConvertTo-Json -Depth 12
    [IO.File]::WriteAllText($temporaryPath, $json, [Text.UTF8Encoding]::new($false))
    [IO.File]::Move($temporaryPath, $Path, $true)
}

function Set-State([string]$Status, [string]$Stage, [string]$Message) {
    $runState.status = $Status
    $runState.stage = $Stage
    $runState.message = $Message
    $runState.updated_at = (Get-Date).ToString('o')
    Write-AtomicJson $statePath $runState
}

function Get-LockInfo([string]$Path) {
    try { return Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json } catch { return $null }
}

function Test-ProcessAlive([object]$ProcessId) {
    $numericId = 0
    return [int]::TryParse([string]$ProcessId, [ref]$numericId) -and $null -ne (Get-Process -Id $numericId -ErrorAction SilentlyContinue)
}

if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Config not found: $ConfigPath" }
$validationOutput = & node $validator --config $ConfigPath 2>&1
if ($LASTEXITCODE -ne 0) { throw "Invalid config: $($validationOutput | Out-String)" }
$config = ($validationOutput | Out-String) | ConvertFrom-Json

$dataDir = [IO.Path]::GetFullPath([string]$config.data_dir)
$runtimeDir = Join-Path $dataDir 'runtime'
$statePath = Join-Path $runtimeDir 'saved-collections-sync.json'
$lockPath = Join-Path $runtimeDir 'saved-collections-sync.lock'
New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null

if (Test-Path -LiteralPath $lockPath) {
    $existingLock = Get-LockInfo $lockPath
    if ($existingLock -and (Test-ProcessAlive $existingLock.process_id)) {
        throw "A sync lock is held by live process $($existingLock.process_id): $lockPath"
    }
    Remove-Item -LiteralPath $lockPath -Force
}

$lockStream = $null
try {
    $lockStream = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    $lockText = [ordered]@{ process_id = $PID; started_at = (Get-Date).ToString('o') } | ConvertTo-Json
    $lockBytes = [Text.Encoding]::UTF8.GetBytes($lockText)
    $lockStream.Write($lockBytes, 0, $lockBytes.Length)
    $lockStream.Flush()

    $runState = [ordered]@{
        status = 'running'
        stage = 'initializing'
        message = 'Starting saved-collection synchronization'
        started_at = (Get-Date).ToString('o')
        updated_at = (Get-Date).ToString('o')
        process_id = $PID
        config_path = [IO.Path]::GetFullPath($ConfigPath)
        folders = @()
        total_new = 0
    }
    Set-State 'running' 'initializing' 'Configuration loaded'

    $results = @()
    foreach ($folder in @($config.folders)) {
        Set-State 'running' "sync:$folder" "Synchronizing $folder"
        $raw = & node $syncScript --config $ConfigPath --folder $folder 2>&1
        if ($LASTEXITCODE -ne 0) { throw "Collection sync failed for $folder (exit code $LASTEXITCODE): $($raw | Out-String)" }
        $summary = ($raw | Out-String) | ConvertFrom-Json
        $results += $summary
        $runState.folders = $results
        $runState.total_new = @($results | Measure-Object -Property added_count -Sum).Sum
        Set-State 'running' "synced:$folder" "Synchronized $folder"
    }

    $partialFolders = @($results | Where-Object { $_.status -eq 'partial' })
    if ($partialFolders.Count -gt 0) {
        $runState.pipeline = [ordered]@{ status = 'skipped'; reason = 'partial_sync'; folders = @($partialFolders.folder) }
        Set-State 'partial' 'partial' 'One or more folders did not match their declared item count; pipeline skipped'
    } elseif ($runState.total_new -gt 0 -and $config.pipeline_command -and $config.pipeline_command.file_path) {
        $commandPath = [string]$config.pipeline_command.file_path
        if (-not (Test-Path -LiteralPath $commandPath)) { throw "Configured pipeline command was not found: $commandPath" }
        Set-State 'running' 'pipeline' 'Running configured local post-sync pipeline'
        $priorState = $env:DOUYIN_SYNC_STATE_PATH
        $priorData = $env:DOUYIN_SYNC_DATA_DIR
        $priorTotal = $env:DOUYIN_SYNC_TOTAL_NEW
        try {
            $env:DOUYIN_SYNC_STATE_PATH = $statePath
            $env:DOUYIN_SYNC_DATA_DIR = $dataDir
            $env:DOUYIN_SYNC_TOTAL_NEW = [string]$runState.total_new
            $pipelineOutput = & $commandPath @($config.pipeline_command.arguments)
            if ($LASTEXITCODE -ne 0) { throw "Configured pipeline failed with exit code $LASTEXITCODE." }
            $runState.pipeline = [ordered]@{ status = 'completed'; output = @($pipelineOutput) }
        } finally {
            $env:DOUYIN_SYNC_STATE_PATH = $priorState
            $env:DOUYIN_SYNC_DATA_DIR = $priorData
            $env:DOUYIN_SYNC_TOTAL_NEW = $priorTotal
        }
    } else {
        $runState.pipeline = [ordered]@{ status = 'skipped'; reason = 'no_pipeline_command' }
    }

    if ($runState.status -ne 'partial') {
        Set-State 'completed' 'completed' 'Saved-collection synchronization completed'
    }
    $runState | ConvertTo-Json -Depth 12
} catch {
    if ($null -ne $runState) {
        Set-State 'failed' $runState.stage $_.Exception.Message
    }
    throw
} finally {
    if ($lockStream) { $lockStream.Dispose() }
    if (Test-Path -LiteralPath $lockPath) { Remove-Item -LiteralPath $lockPath -Force }
}
