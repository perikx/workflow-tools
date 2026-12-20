#Requires -Version 5.1
[CmdletBinding()]
param(
    [switch]$Interactive,
    [ValidateSet('main','feat/interactive-setup')][string]$Branch = 'main',
    [ValidateSet('Developer','Worker','Coordinator')][string]$Role = 'Developer',
    [ValidateSet('Existing','Codex','Claude','Both')][string]$Agent = 'Existing',
    [string]$Destination = (Join-Path $HOME 'workspace\workflow-tools'),
    [string]$Local,
    [string]$PoolConfig,
    [switch]$Hooks,
    [switch]$External,
    [switch]$AutoSync,
    [switch]$DisableSync,
    [switch]$Preview
)
$ErrorActionPreference = 'Stop'
if (!$PSBoundParameters.Count) { $Interactive = $true }
if ($Interactive -and ($PSBoundParameters.Keys | Where-Object { $_ -notin 'Interactive','Branch','Destination' })) {
    throw 'Use the wizard or the scripted options separately.'
}
if (!$Interactive -and $Branch -ne 'main') { throw 'Use -Interactive for the preview branch.' }
$repo = 'https://github.com/perikx/workflow-tools.git'
$Destination = [IO.Path]::GetFullPath($Destination)
$task = 'WorkflowToolsSync-' + [Environment]::UserName
$script = Join-Path $Destination 'sync.mjs'
function Invoke-Checked([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}
function Install-Requirement([string]$Name,[string]$Id) {
    if (Get-Command $Name -ErrorAction SilentlyContinue) { return }
    Invoke-Checked winget @('install','--exact','--source','winget','--id',$Id)
    $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
    if (!(Get-Command $Name -ErrorAction SilentlyContinue)) { throw "Restart PowerShell and run setup again for $Name." }
}
if ($AutoSync -and $DisableSync) { throw 'Choose one sync action.' }
if ($PoolConfig -and $Role -ne 'Coordinator') { throw 'Use -PoolConfig with the Coordinator role.' }
if ($Role -eq 'Worker' -and ($Hooks -or $External -or $Local -or $Agent -ne 'Existing')) { throw 'Worker only installs build tools.' }
if ($Local -and !(Test-Path -LiteralPath $Local -PathType Container)) { throw 'Choose an existing private folder.' }
if ($Preview) {
    Write-Output "Role $Role. Agent $Agent. Checkout $Destination. Automatic sync $AutoSync. Disable sync $DisableSync."
    return
}
if ($DisableSync) {
    $old = Get-ScheduledTask -TaskName $task -TaskPath '\' -ErrorAction Stop
    if ($old.Description -ne "Update workflow-tools at $Destination") { throw 'Task belongs to another installation.' }
    Unregister-ScheduledTask -InputObject $old -Confirm:$false
    return
}
Install-Requirement git.exe Git.Git
Install-Requirement node.exe OpenJS.NodeJS.LTS
if ([int](& node.exe -p 'parseInt(process.versions.node)') -lt 22) { throw 'Upgrade Node.js to 22 or later.' }
if (!(Test-Path -LiteralPath $Destination)) {
    Invoke-Checked git.exe @('clone','--quiet','--branch',$Branch,$repo,$Destination)
}
if (!(Test-Path -LiteralPath "$Destination\.git" -PathType Container) -or
    (git.exe -C $Destination remote get-url origin) -ne $repo -or
    (git.exe -C $Destination branch --show-current) -ne $Branch -or
    (git.exe -C $Destination status --porcelain)) { throw "Use a clean workflow-tools checkout on $Branch." }
Invoke-Checked git.exe @('-C',$Destination,'fetch','--quiet','origin',"refs/heads/$Branch")
Invoke-Checked git.exe @('-C',$Destination,'merge-base','--is-ancestor','HEAD','FETCH_HEAD')
Invoke-Checked git.exe @('-C',$Destination,'merge','--quiet','--ff-only','FETCH_HEAD')
if ($Interactive) {
    $bin = Join-Path $Destination 'bin'
    if ($bin.Contains(';')) { throw 'Choose a destination without a semicolon.' }
    $existing = Get-Command workflow -ErrorAction SilentlyContinue
    if ($existing -and $existing.Source -ne (Join-Path $bin 'workflow.cmd')) { throw 'Another workflow command is on PATH.' }
    & node.exe "$Destination\workflow.mjs" setup
    if ($LASTEXITCODE -eq 130) { return }
    if ($LASTEXITCODE -notin 0,4) { throw 'Setup stopped. Check the message above.' }
    $userPath = [string][Environment]::GetEnvironmentVariable('Path','User')
    if ($bin -notin ($userPath -split ';')) {
        [Environment]::SetEnvironmentVariable('Path',($userPath.TrimEnd(';') + ';' + $bin).TrimStart(';'),'User')
    }
    if ($bin -notin ($env:Path -split ';')) { $env:Path += ";$bin" }
    if ($LASTEXITCODE -eq 4) { throw 'Setup saved. The selected action did not finish. Run workflow.cmd to retry.' }
    Write-Output 'Run workflow.cmd in your project to start.'
    return
}
if ($Role -ne 'Developer') {
    if (!(Get-Command py.exe -ErrorAction SilentlyContinue)) { Install-Requirement py.exe Python.Python.3.12 }
    Invoke-Checked py.exe @('-3','-c','import sys; sys.exit(sys.version_info < (3,11))')
    Invoke-Checked py.exe @('-3','-m','pip','install','--user','psutil')
    Invoke-Checked py.exe @('-3',"$Destination\tools\pool\resources.py")
    if ($PoolConfig) {
        $path = (Resolve-Path -LiteralPath $PoolConfig).Path
        Invoke-Checked py.exe @('-3',"$Destination\tools\pool\pool.py",'--config',$path,'status')
        Write-Output "Dashboard command: py -3 `"$Destination\tools\pool\pool.py`" --config `"$path`" dashboard"
    }
}
if ($Role -ne 'Worker') {
    foreach ($entry in @(@('Codex','@openai/codex','.codex',$env:CODEX_HOME),@('Claude','@anthropic-ai/claude-code','.claude',$env:CLAUDE_CONFIG_DIR))) {
        if ($Agent -in @('Both',$entry[0])) {
            if (!(Get-Command $entry[0] -ErrorAction SilentlyContinue)) { Invoke-Checked npm.cmd @('install','-g',$entry[1]) }
            $folder = if ($entry[3]) { $entry[3] } else { Join-Path $HOME $entry[2] }
            [IO.Directory]::CreateDirectory($folder) | Out-Null
        }
    }
    $options = @("$Destination\install.mjs")
    if ($Hooks) { $options += '--hooks' }
    if ($External) { $options += '--external' }
    if ($Local) { $options += @('--local', (Resolve-Path -LiteralPath $Local).Path) }
    $plan = Invoke-Checked node.exe $options
    $plan | Write-Output
    if ($plan -match '^CLIs found: none') { throw 'Start your CLI first or select -Agent Codex, Claude or Both.' }
    if ($plan -match '^  conflict ') { throw 'Resolve the reported conflicts first.' }
    Invoke-Checked node.exe ($options + '--apply')
    Invoke-Checked node.exe @("$Destination\install.mjs",'--check')
}
if ($AutoSync) {
    $argsText = '"' + $script + '"'
    if ($Role -eq 'Worker') { $argsText += ' --tools-only' }
    $description = "Update workflow-tools at $Destination"
    $old = Get-ScheduledTask -TaskName $task -TaskPath '\' -ErrorAction SilentlyContinue
    if ($old -and $old.Description -ne $description) { throw 'Choose the original installation for automatic sync.' }
    if (!(Test-Path -LiteralPath $script -PathType Leaf)) { throw 'Update the checkout before enabling sync.' }
    $action = New-ScheduledTaskAction -Execute (Get-Command node.exe).Source -Argument $argsText -WorkingDirectory $Destination
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours 1)
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $task -Description $description -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
}
