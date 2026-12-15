'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),vm=require('node:vm');
const host=require('./accountBrowserHost');
test('native Chrome shares its locally created session across work tabs and preserves it on restart',{timeout:60000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'conveniente-native-profile-'));
 const server=http.createServer((req,res)=>{
  if(req.url==='/sign-in')res.setHeader('Set-Cookie',['c_user=fixture; Max-Age=3600; Path=/','xs=fixture-session; HttpOnly; Max-Age=3600; Path=/','datr=fixture-native; Max-Age=3600; Path=/','sb=fixture-device; Max-Age=3600; Path=/','fr=fixture-renewed; Max-Age=3600; Path=/']);
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Local native session fixture</title><p>Native session</p>');
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;let browser,ownership;
 const start=async()=>{
  ownership=await host.lock(dir);
  browser=await require('puppeteer').launch({headless:true,userDataDir:dir,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--no-sandbox']});
  ownership.attach(browser);host.register('fixture-native',browser);return (await browser.pages())[0];
 };
 try{
  const main=await start(),pid=browser.process().pid;main.setCookie=()=>assert.fail('cookie injection');
  assert.equal((await main.cookies(origin)).length,0);await main.goto(origin+'/sign-in');await main.evaluate(()=>localStorage.setItem('native-fixture','persisted'));
  const initial=(await main.cookies(origin)).sort((a,b)=>a.name.localeCompare(b.name));assert.equal(initial.length,5);
  await assert.rejects(host.lock(dir),/profile_in_use/);
  const source=fs.readFileSync(require.resolve('./robeRail'),'utf8'),a=source.indexOf('async function soleCreatePage('),b=source.indexOf('const isolatedProfiles',a);
  const create=vm.runInNewContext(source.slice(a,b)+';soleCreatePage',{newPageDaConta:async value=>{assert.equal(value,browser);return value.newPage()}});
  for(const role of ['Robe','Renovador','ID']){
   browser.__ctRobeRail={};const work=await create(browser,'fixture-native');work.setCookie=()=>assert.fail('cookie copy');await work.goto(origin+'/work');
   assert.equal(browser.process().pid,pid);assert.equal((await browser.pages()).length,2);assert.deepEqual((await work.cookies(origin)).sort((a,b)=>a.name.localeCompare(b.name)),initial,role);
   assert.equal(await work.evaluate(()=>localStorage.getItem('native-fixture')),'persisted');await work.close();assert.equal(main.isClosed(),false);assert.equal(main.url(),origin+'/sign-in');
  }
  await browser.close();browser=null;
  for(let i=0;i<40&&fs.existsSync(ownership.file);i++)await new Promise(r=>setTimeout(r,50));
  assert.equal(fs.existsSync(ownership.file),false,'Chrome exit releases its profile ownership');
  const reopened=await start();await reopened.goto(origin+'/work');
  assert.deepEqual((await reopened.cookies(origin)).map(c=>[c.name,c.value]).sort(),initial.map(c=>[c.name,c.value]).sort());assert.equal(await reopened.evaluate(()=>localStorage.getItem('native-fixture')),'persisted');
 }finally{
  if(browser)await browser.close();ownership?.release();await new Promise(resolve=>server.close(resolve));
  const resolved=path.resolve(dir);if(!resolved.startsWith(path.resolve(os.tmpdir())+path.sep))throw Error('unsafe fixture cleanup');
  await fs.promises.rm(resolved,{recursive:true,force:true,maxRetries:8,retryDelay:350});
 }
});
