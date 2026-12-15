'use strict';
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const path=require('node:path');

// This only runs when the registered worker no longer exists. Keep a native
// handle open while checking the process birth and exact Chrome root argument.
const script=String.raw`
$ErrorActionPreference='Stop'
$target=$env:CT_PROFILE_ORPHAN | ConvertFrom-Json
$p=Get-Process -Id $target.pid -ErrorAction SilentlyContinue
if ($null -eq $p) { exit 0 }
try {
  $null=$p.Handle
  $born=([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()
  if ($born -lt ($target.notBefore-1000) -or $born -gt ($target.notAfter+1000)) { exit 2 }
  $w=Get-CimInstance Win32_Process -Filter ("ProcessId = "+$target.pid)
  if (!$w -or $w.Name -notin @('chrome.exe','chromium.exe','msedge.exe') -or $w.CommandLine -match '(?:^|\s)"?--type=') { exit 3 }
  if ([Math]::Abs(([DateTimeOffset]$w.CreationDate).ToUnixTimeMilliseconds()-$born) -gt 1000) { exit 4 }
  $dirs=[regex]::Matches($w.CommandLine,'(?i)(?:^|\s)(?:"--user-data-dir=([^"]+)"|--user-data-dir="([^"]+)"|--user-data-dir=([^\s"]+))(?=\s|$)')
  if ($dirs.Count -ne 1) { exit 5 }
  $dir=$dirs[0].Groups[1].Value+$dirs[0].Groups[2].Value+$dirs[0].Groups[3].Value
  if ([IO.Path]::GetFullPath($dir) -ne $target.directory) { exit 6 }
  $row=Get-Content -LiteralPath $target.file -Raw | ConvertFrom-Json
  if ($row.token -cne $target.token -or $row.chromePid -ne $p.Id -or $p.HasExited) { exit 7 }
  $p.Kill()
  if (!$p.WaitForExit(5000)) { exit 8 }
} finally { $p.Dispose() }
`;
async function recoverOrphan(pid,directory,{file,token,notBefore,notAfter}){
 if(process.platform!=='win32'||!Number.isSafeInteger(pid)||pid<=0||!token||
    !Number.isFinite(notBefore)||!Number.isFinite(notAfter)||notBefore>notAfter||
    file!==path.join(directory,'.conveniente-browser-owner.json'))throw Error('orphan_proof_missing');
 const target=JSON.stringify({pid,directory,file,token,notBefore,notAfter});
 try{
  await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
   {env:{...process.env,CT_PROFILE_ORPHAN:target},windowsHide:true,timeout:15000,maxBuffer:4096});
 }catch{throw Error('orphan_exit_unconfirmed');}
}
module.exports={recoverOrphan};
