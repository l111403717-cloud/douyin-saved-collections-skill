param(
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'
$syncScript = Join-Path $PSScriptRoot 'sync-saved-collection.mjs'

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

if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Config not found: $ConfigPath" }
$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding utf8 | ConvertFrom-Json
if (-not $config.data_dir) { throw 'Config data_dir is required.' }
if (-not @($config.folders).Count) { throw 'Config folders must contain at least one saved folder name.' }

$dataDir = [IO.Path]::GetFullPath([string]$config.data_dir)
$runtimeDir = Join-Path $dataDir 'runtime'
$statePath = Join-Path $runtimeDir 'saved-collections-sync.json'
$lockPath = Join-Path $runtimeDir 'saved-collections-sync.lock'
New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null

if (Test-Path -LiteralPath $lockPath) {
    $age = (Get-Date) - (Get-Item -LiteralPath $lockPath).LastWriteTime
    if ($age.TotalHours -gt 12) {
        Remove-Item -LiteralPath $lockPath -Force
    } else {
        throw "A sync lock already exists: $lockPath"
    }
}

$lockStream = $null
try {
    $lockStream = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $lockText = "pid=$PID`nstarted_at=$((Get-Date).ToString('o'))`n"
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
        $raw = & node $syncScript --config $ConfigPath --folder $folder
        if ($LASTEXITCODE -ne 0) { throw "Collection sync failed for $folder (exit code $LASTEXITCODE)." }
        $summary = $raw | ConvertFrom-Json
        $results += $summary
        $runState.folders = $results
        $runState.total_new = @($results | Measure-Object -Property added_count -Sum).Sum
        Set-State 'running' "synced:$folder" "Synchronized $folder"
    }

    if ($runState.total_new -gt 0 -and $config.pipeline_command -and $config.pipeline_command.file_path) {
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

    Set-State 'completed' 'completed' 'Saved-collection synchronization completed'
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
