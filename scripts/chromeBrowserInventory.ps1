# Read-only inventory. No command lines, cookie values or URL queries leave it.
function ConvertTo-ChromeBrowserInventory {
    param([object[]]$ProcessRows)
    foreach ($row in @($ProcessRows | Select-Object -First 2000)) {
        $command = [string]$row.CommandLine
        if ([string]$row.Name -notmatch '^(chrome|chromium)\.exe$' -or $command -match '(?i)(?:^|\s)--type(?:=|\s)') { continue }
        $match = [regex]::Match($command, '(?i)(?:"--user-data-dir=([^"]+)"|--user-data-dir=(?:"([^"]+)"|''([^'']+)''|([^\s"]+)))')
        if (-not $match.Success) { continue }
        $directory = @($match.Groups[1].Value, $match.Groups[2].Value, $match.Groups[3].Value, $match.Groups[4].Value) | Where-Object { $_ } | Select-Object -First 1
        $role = 'other'
        if ($command -match '(?i)(?:^|\s)--conveniente-city-collector(?:\s|$)') { $role = 'collector' }
        elseif ($directory -match '(?i)[\\/]Conveniente[\\/]') { $role = 'account' }
        elseif ($directory -match '(?i)[\\/]ConvenienteRobe[\\/]') { $role = 'legacy_robe' }
        $created = $null
        try { if ($row.CreationDate) { $created = ([datetime]$row.CreationDate).ToUniversalTime().ToString('o') } } catch {}
        [pscustomobject]@{ pid = [int]$row.ProcessId; parentPid = [int]$row.ParentProcessId; role = $role; userDataDir = [string]$directory; createdUtc = $created }
    }
}

function Get-ChromeBrowserInventory {
    $targetBudget = [Diagnostics.Stopwatch]::StartNew()
    $processRows = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='chromium.exe'" -ErrorAction Stop)
    foreach ($browser in @(ConvertTo-ChromeBrowserInventory -ProcessRows $processRows | Select-Object -First 256)) {
        $targets = @()
        $targetError = $null
        try {
            $portFile = Join-Path $browser.userDataDir 'DevToolsActivePort'
            if ($targetBudget.ElapsedMilliseconds -lt 15000 -and (Test-Path -LiteralPath $portFile)) {
                $port = 0
                $first = [string](Get-Content -LiteralPath $portFile -TotalCount 1 -ErrorAction Stop)
                if ([int]::TryParse($first, [ref]$port) -and $port -gt 0 -and $port -le 65535) {
                    $rows = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $port + '/json/list') -TimeoutSec 2 -ErrorAction Stop
                    $targets = @($rows | Where-Object { $_.type -eq 'page' } | Select-Object -First 8 | ForEach-Object {
                        $url = [string]$_.url
                        $hostName = $null
                        $urlPath = $null
                        try { $uri = [uri]$url; $hostName = $uri.Host; $urlPath = $uri.AbsolutePath } catch {}
                        if ($url -eq 'about:blank') { $urlPath = 'about:blank' }
                        [pscustomobject]@{ hostName = $hostName; path = $urlPath }
                    })
                }
            }
        } catch { $targetError = 'target_list_unavailable' }
        $browser | Add-Member -NotePropertyName pages -NotePropertyValue $targets
        $browser | Add-Member -NotePropertyName targetError -NotePropertyValue $targetError
        $browser
    }
}
