param(
    [ValidateSet('Launch','Run')][string]$Mode = 'Launch',
    [Parameter(Mandatory=$true)][guid]$RequestId,
    [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$IndexPid,
    [ValidateRange(1,65535)][int]$Port = 8088
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$pendingFile = Join-Path $repoRoot 'dados\restart_full_pending.json'
$statusFile = Join-Path $repoRoot 'dados\restart_full_status.json'
$porteiro = 'C:\auto_vigia\manutencao.ps1'

if ($Mode -eq 'Launch') {
    try {
        # WMI owns the helper, so stopping Index cannot kill its own restart.
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
        $command = '"' + $psExe + '" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Mode Run -RequestId ' + $RequestId + ' -IndexPid ' + $IndexPid + ' -Port ' + $Port
        $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=$command; CurrentDirectory=$repoRoot; ProcessStartupInformation=$startup}
        if ($created.ReturnValue -ne 0 -or $created.ProcessId -lt 1) { throw "wmi_create_failed:$($created.ReturnValue)" }
        @{ok=$true;helperPid=[int]$created.ProcessId} | ConvertTo-Json -Compress
        exit 0
    } catch {
        @{ok=$false;error=$_.Exception.Message} | ConvertTo-Json -Compress
        exit 1
    }
}

$previousProofs = @()
try {
    $previous = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
    if ($previous.phase -eq 'index_restarted' -and [int]$previous.newIndexPid -eq $IndexPid) {
        $previousProofs += @{phase='index_restarted';oldIndexPid=[int]$previous.oldIndexPid;newIndexPid=[int]$previous.newIndexPid;startedAt=[double]$previous.startedAt}
        $previousProofs += @($previous.previousIndexRestarts | Select-Object -First 31)
    }
} catch {}
$receipt = @{requestId=[string]$RequestId;oldIndexPid=$IndexPid;startedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();phase='starting';previousIndexRestarts=$previousProofs}
function Save-Receipt([string]$Phase) {
    $receipt.phase = $Phase
    $receipt.updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    for ($writeAttempt=0; $writeAttempt -lt 3; $writeAttempt++) {
        try {
            [IO.File]::WriteAllText(($statusFile+'.tmp'), ($receipt | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
            Move-Item -LiteralPath ($statusFile+'.tmp') -Destination $statusFile -Force
            return
        } catch {
            $receipt.receiptWriteError = $_.Exception.Message
            Start-Sleep -Milliseconds 100
        }
    }
}
function Listen-Pid {
    $row = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($row) { return [int]$row.OwningProcess }
    return 0
}
function Test-IndexOwner($candidate) {
    if (-not $candidate -or $candidate.Name -ne 'node.exe') { return $false }
    $absolute = $candidate.CommandLine -match [regex]::Escape((Join-Path $repoRoot 'index.js'))
    $relative = $candidate.CommandLine -match '(?i)(?:\s|\")index\.js(?:\s|\"|$)'
    return ($absolute -or $relative)
}
function Start-Conveniente {
    & $psExe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File $porteiro -Action start | Out-Null
}
function Test-ConsoleOwner($candidate, [string]$Title) {
    if (-not $candidate -or $candidate.Name -notin @('powershell.exe','pwsh.exe','cmd.exe')) { return $false }
    return ($Title -eq 'Conveniente_Node' -or $candidate.CommandLine -match '(?i)convenienteNodeHost\.ps1')
}
$stopped = $false
try {
    $pending = Get-Content -LiteralPath $pendingFile -Raw | ConvertFrom-Json
    if ($pending.requestId -ne [string]$RequestId -or $pending.indexPid -ne $IndexPid) { throw 'restart_request_mismatch' }
    if ($pending.deadlineAt -lt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { throw 'restart_request_expired' }
    if (-not (Test-Path -LiteralPath $porteiro)) { throw 'porteiro_not_installed' }
    $oldProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$IndexPid"
    if ((Listen-Pid) -ne $IndexPid -or -not (Test-IndexOwner $oldProcess)) { throw 'index_owner_not_verified' }
    Save-Receipt 'scheduled'
    Start-Sleep -Seconds 5
    Save-Receipt 'stopping_workers'
    $stopBody = @{confirm=$true;restartRequestId=[string]$RequestId} | ConvertTo-Json -Compress
    $stop = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/cells/stop" -Method Post -ContentType 'application/json' -Body $stopBody -TimeoutSec 180
    if ($stop.ok -ne $true) { throw 'workers_stop_unconfirmed' }
    $sameProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$IndexPid"
    if ($sameProcess.CreationDate -ne $oldProcess.CreationDate -or (Listen-Pid) -ne $IndexPid) { throw 'index_identity_changed' }
    $legacyHoldAt = 0
    if ($stop.restartHoldOwner -ne ('full_restart:' + [string]$RequestId)) {
        # Older Index versions use a generic marker. Bind this migration to
        # the exact timestamp created by the stop call, never a later stop.
        $stopHold = Get-Content -LiteralPath (Join-Path $repoRoot 'dados/human_boot_hold.json') -Raw | ConvertFrom-Json
        $legacyHoldAt = [long]$stopHold.at
    }
    & $oldProcess.ExecutablePath (Join-Path $repoRoot 'scripts/fullRestart.js') 'release-owned-hold' ([string]$RequestId) ([string]$legacyHoldAt) | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'restart_hold_release_unconfirmed' }
    $receipt.restartHoldReleased = $true
    # Only this Index and its dedicated console host; never every node.exe.
    # Legacy launchers may use a relative script or an intermediate cmd.exe.
    # Capture only this Index's ancestors before stopping anything. A stranded
    # NoExit console otherwise makes Porteiro refuse its replacement for 3 min.
    $ancestorPid = [int]$oldProcess.ParentProcessId
    $consoleOwners = @()
    for ($depth=0; $depth -lt 4 -and $ancestorPid -gt 0; $depth++) {
        $candidate = Get-CimInstance Win32_Process -Filter "ProcessId=$ancestorPid" -ErrorAction SilentlyContinue
        if (-not $candidate) { break }
        $title = [string](Get-Process -Id $ancestorPid -ErrorAction SilentlyContinue).MainWindowTitle
        if (Test-ConsoleOwner $candidate $title) { $consoleOwners += $candidate }
        $ancestorPid = [int]$candidate.ParentProcessId
    }
    foreach ($owner in $consoleOwners) {
        $currentOwner = Get-CimInstance Win32_Process -Filter "ProcessId=$($owner.ProcessId)" -ErrorAction SilentlyContinue
        if ($currentOwner -and $currentOwner.CreationDate -eq $owner.CreationDate) { Stop-Process -Id $owner.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    Stop-Process -Id $IndexPid -Force -ErrorAction SilentlyContinue
    $stopped = $true
    Save-Receipt 'starting_index'
    if ((Listen-Pid) -eq 0) { Remove-Item -LiteralPath 'C:\auto_vigia\index_start.lock' -Force -ErrorAction SilentlyContinue }
    Start-Conveniente
    $until = (Get-Date).AddSeconds(240)
    $newPid = 0
    while ((Get-Date) -lt $until) {
        $newPid = Listen-Pid
        if ($newPid -gt 0 -and $newPid -ne $IndexPid) {
            try {
                $newOwner = Get-CimInstance Win32_Process -Filter "ProcessId=$newPid"
                $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/status" -TimeoutSec 5
                if ((Test-IndexOwner $newOwner) -and $health -isnot [string] -and $health.PSObject.Properties.Name -contains 'perfis' -and [double]$health.ts -ge $receipt.startedAt) { break }
            } catch {}
        }
        $newPid = 0
        Start-Sleep -Seconds 2
    }
    if ($newPid -le 0) { throw 'new_index_not_confirmed' }
    $receipt.newIndexPid = $newPid
    Save-Receipt 'index_online'
    $preserveScheduledClose = $pending.reopenAfterRestart -eq $false
    try {
        $currentDesired = Get-Content -LiteralPath (Join-Path $repoRoot 'dados/desired.json') -Raw | ConvertFrom-Json
        if ($currentDesired._autoOpen.enabled -eq $false -and $currentDesired._autoOpen.changedBy -eq 'daily_window_scheduler') { $preserveScheduledClose = $true }
    } catch {}
    if ($preserveScheduledClose) {
        $receipt.openingAccepted = $false
        $receipt.openingSkipped = 'daily_window_scheduler'
    } else {
        try {
            $opened = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/perfis/open-all-24h" -Method Post -ContentType 'application/json' -Body '{}' -TimeoutSec 15
            $receipt.openingAccepted = $opened.ok -ne $false
        } catch {
            $receipt.openingAccepted = $null
            $receipt.openingNote = 'opening_request_not_confirmed_check_server_status'
        }
    }
    Save-Receipt 'index_restarted'
} catch {
    $receipt.error = $_.Exception.Message
    Save-Receipt 'failed'
    if ($stopped) { try { Start-Conveniente } catch {} }
} finally {
    try {
        $current = Get-Content -LiteralPath $pendingFile -Raw | ConvertFrom-Json
        if ($current.requestId -eq [string]$RequestId) { Remove-Item -LiteralPath $pendingFile -Force }
    } catch {}
}
