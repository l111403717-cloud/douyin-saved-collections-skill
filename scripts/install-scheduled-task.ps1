param(
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath,
    [string]$TaskName = 'Douyin Saved Collections',
    [ValidateRange(1, 24)]
    [int]$EveryHours = 24
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Config not found: $ConfigPath" }
$syncScript = Join-Path $PSScriptRoot 'sync.ps1'
$pwsh = (Get-Command pwsh.exe -ErrorAction Stop).Source
$arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$syncScript`" -ConfigPath `"$([IO.Path]::GetFullPath($ConfigPath))`""

$action = New-ScheduledTaskAction -Execute $pwsh -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours $EveryHours) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 6) -StartWhenAvailable
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description 'Synchronizes configured Douyin saved-collection folders.' -Force | Out-Null
Write-Output "Scheduled task installed: $TaskName"
