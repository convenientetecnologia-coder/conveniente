'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),cp=require('node:child_process');
test('Windows inventory separates account/collector Chrome roots, excludes renderers and never exports arguments or URL queries',{skip:process.platform!=='win32'},()=>{
 const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const module=path.join(__dirname,'chromeBrowserInventory.ps1').replace(/'/g,"''");
 const rows=[
  {Name:'chrome.exe',ProcessId:11,ParentProcessId:2,CommandLine:'chrome --user-data-dir="C:\\Users\\Test\\User Data\\Conveniente\\fixture" --proxy-server=http://sensitive-fixture:1234'},
  {Name:'chrome.exe',ProcessId:12,ParentProcessId:2,CommandLine:'chrome --conveniente-city-collector --user-data-dir=C:\\conveniente\\dados\\city-collector-accounts\\fixture'},
  {Name:'chrome.exe',ProcessId:13,ParentProcessId:11,CommandLine:'chrome --type=renderer --user-data-dir=C:\\conveniente\\dados\\child'},
  {Name:'node.exe',ProcessId:14,ParentProcessId:2,CommandLine:'node --user-data-dir=C:\\node'},
  {Name:'chrome.exe',ProcessId:15,ParentProcessId:2,CommandLine:'chrome --user-data-dir=C:\\Users\\Test\\ConvenienteRobe\\fixture'},
  {Name:'chrome.exe',ProcessId:16,ParentProcessId:2,CommandLine:'"C:\\Program Files\\Chrome\\chrome.exe" "--user-data-dir=C:\\Users\\Test\\User Data\\Conveniente\\whole"'}
 ];
 const encoded=Buffer.from(JSON.stringify(rows),'utf8').toString('base64');
 const script=". '"+module+"'; $rows=([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+encoded+"')) | ConvertFrom-Json); @(ConvertTo-ChromeBrowserInventory -ProcessRows $rows) | ConvertTo-Json -Compress -Depth 4";
 const raw=cp.execFileSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',script],{encoding:'utf8',windowsHide:true,timeout:15000});
 const out=JSON.parse(raw.replace(/^\uFEFF/,''));
 assert.deepEqual(out.map(r=>[r.pid,r.parentPid,r.role]),[[11,2,'account'],[12,2,'collector'],[15,2,'legacy_robe'],[16,2,'account']]);
 assert.equal(out[0].userDataDir,'C:\\Users\\Test\\User Data\\Conveniente\\fixture');
 assert.equal(out[3].userDataDir,'C:\\Users\\Test\\User Data\\Conveniente\\whole');
 assert.equal(raw.includes('sensitive-fixture'),false);
 assert.ok(out.every(r=>!('command' in r)&&!('CommandLine' in r)));
});
