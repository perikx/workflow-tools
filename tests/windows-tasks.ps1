$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$script = Join-Path $root 'scripts\windows.ps1'
$tasks = @{}
function Get-ScheduledTask { $tasks.Values }
function New-ScheduledTaskAction { param($Execute,$Argument,$WorkingDirectory) $Argument }
function New-ScheduledTaskTrigger { param([switch]$Daily,[switch]$Once,$At,$RepetitionInterval) if ($Daily) { $At } else { $RepetitionInterval.TotalHours } }
function New-ScheduledTaskSettingsSet { 'Settings' }
function Register-ScheduledTask {
    param($TaskName,$Description,$Action,$Trigger)
    $tasks[$TaskName] = [pscustomobject]@{TaskName=$TaskName; Description=$Description; Action=$Action; Trigger=$Trigger}
}
function Unregister-ScheduledTask { param($InputObject) $tasks.Remove($InputObject.TaskName) }
function Invoke-Tasks([bool]$Updates,[bool]$Night) {
    $env:WORKFLOW_PLAN = @{updates=$Updates;night=$Night} | ConvertTo-Json
    & $script Tasks
}
Invoke-Tasks $false $false
if ($tasks.Count) { throw 'Unexpected task.' }
Invoke-Tasks $true $true
Invoke-Tasks $true $true
$sync = $tasks['WorkflowToolsSync-' + [Environment]::UserName]
$night = $tasks['WorkflowToolsNight-' + [Environment]::UserName]
if ($tasks.Count -ne 2 -or $sync.Action -ne ('"' + $root + '\workflow.mjs" sync') -or $sync.Trigger -ne 1) { throw 'Check sync task.' }
if ($night.Action -ne ('"' + $root + '\workflow.mjs" night') -or $night.Trigger -ne '01:05') { throw 'Check night task.' }
Invoke-Tasks $true $false
if ($tasks.Count -ne 1) { throw 'Remove night task.' }
$tasks[$sync.TaskName].Description = 'Other installation'
try { Invoke-Tasks $false $false; throw 'Missing ownership check.' }
catch { if ($_.Exception.Message -notlike '*another installation*') { throw } }
if ($tasks.Count -ne 1) { throw 'Keep unrelated tasks.' }
