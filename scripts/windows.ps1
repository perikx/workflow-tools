#Requires -Version 5.1
param([ValidateSet('Requirements','Tasks')][string]$Step)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$plan = $env:WORKFLOW_PLAN | ConvertFrom-Json
$root = Split-Path $PSScriptRoot -Parent

function Invoke-Tool([string]$File, [string[]]$Arguments) {
    & $File @Arguments | ForEach-Object { [Console]::Error.WriteLine($_) }
    if ($LASTEXITCODE -ne 0) { throw "$File failed. Fix the error and run setup again." }
}

function Install-Tool([string]$Name,[string]$Id) {
    if (Get-Command $Name -ErrorAction SilentlyContinue) { return }
    Invoke-Tool winget @('install','--exact','--source','winget','--id',$Id)
    $env:Path += ';' + [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
    if (!(Get-Command $Name -ErrorAction SilentlyContinue)) { throw "Restart PowerShell and run setup again for $Name." }
}

if ($Step -eq 'Requirements') {
    $packages = @{codex='@openai/codex'; claude='@anthropic-ai/claude-code'; gemini='@google/gemini-cli'; opencode='opencode-ai'}
    foreach ($agent in $plan.agents) {
        if (Get-Command $agent -CommandType Application -ErrorAction SilentlyContinue) { continue }
        if ($agent -eq 'vibe') {
            Install-Tool uv.exe astral-sh.uv
            Invoke-Tool uv.exe @('tool','install','--python','3.14','mistral-vibe')
            Invoke-Tool uv.exe @('tool','update-shell')
        } elseif ($packages.ContainsKey($agent)) {
            Invoke-Tool npm.cmd @('install','--global',$packages[$agent])
        } else { throw 'Unknown agent.' }
        $env:Path += ';' + [Environment]::GetEnvironmentVariable('Path','User')
        if (!(Get-Command $agent -CommandType Application -ErrorAction SilentlyContinue)) { throw "Add $agent to PATH and run setup again." }
    }
    if ($plan.memory -or $plan.pool) {
        Install-Tool py.exe Python.Python.3.12
        Invoke-Tool py.exe @('-3','-c','import sys; sys.exit(sys.version_info < (3,11))')
        if ($plan.pool) {
            & py.exe -3 -c "import importlib.util,sys; sys.exit(importlib.util.find_spec('psutil') is None)"
            if ($LASTEXITCODE) { Invoke-Tool py.exe @('-3','-m','pip','install','--user','psutil') }
        }
        Write-Output (Get-Command py.exe).Source
    }
    return
}

function Set-WorkflowTask([string]$Kind,[string]$Description,[bool]$Enabled) {
    $name = 'WorkflowTools' + $Kind + '-' + [Environment]::UserName
    $old = Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object TaskName -eq $name
    if ($old -and $old.Description -ne $Description) { throw "$name belongs to another installation." }
    if (!$Enabled) {
        if ($old) { Unregister-ScheduledTask -InputObject $old -Confirm:$false }
        return
    }
    $arguments = '"' + $root + '\workflow.mjs" ' + $Kind.ToLowerInvariant()
    $action = New-ScheduledTaskAction -Execute (Get-Command node.exe).Source -Argument $arguments -WorkingDirectory $root
    if ($Kind -eq 'Night') {
        $trigger = New-ScheduledTaskTrigger -Daily -At '01:05'
    } else {
        $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours 1)
    }
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $name -Description $Description -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
}
Set-WorkflowTask Sync "Update workflow-tools at $root" $plan.updates
Set-WorkflowTask Night "Merge queued branches at $root" $plan.night
