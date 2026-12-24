'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const sourcePath=require.resolve('./serverConfig');
function isolated(dir){
 let source=fs.readFileSync(sourcePath,'utf8');
 for(const [field,file]of [['CONFIG_PATH','config.json'],['LAST_GOOD_PATH','last-good.json'],['STAMP_PATH','stamp.json']])source=source.replace(new RegExp('const '+field+' = [^;]+;'),'const '+field+' = '+JSON.stringify(path.join(dir,file))+';');
 const module={exports:{}};vm.runInNewContext(source,{module,exports:module.exports,require:createRequire(sourcePath),__dirname:path.dirname(sourcePath),process,console,Buffer,setTimeout,clearTimeout});return module.exports;
}
test('group mode and both limits survive atomic save, fresh load and unrelated partial saves; automatic remains selectable',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v5-group-config-'));try{
  let config=isolated(dir);assert.equal(config.buildNormalizedConfig({}).robe.v5AssignmentMode,'automatic');
  const result=config.writeServerConfigAtomic({payload:{robe:{workMode:'v5_accounts',v5AssignmentMode:'shared_groups',v5AccountsPerGroup:6,v5MaxCitiesPerGroup:2}},updatedBy:'test'});assert.equal(result.ok,true);
  config=isolated(dir);let saved=config.readServerConfigEffective();assert.equal(saved.robe.v5AssignmentMode,'shared_groups');assert.equal(saved.robe.v5AccountsPerGroup,6);assert.equal(saved.robe.v5MaxCitiesPerGroup,2);
  assert.equal(config.writeServerConfigAtomic({payload:{robe:{cooldownMinMinutes:150,cooldownMaxMinutes:300}}}).ok,true);
  saved=isolated(dir).readServerConfigEffective();assert.equal(saved.robe.v5AssignmentMode,'shared_groups');assert.equal(saved.robe.v5AccountsPerGroup,6);assert.equal(saved.robe.v5MaxCitiesPerGroup,2);
  assert.equal(config.writeServerConfigAtomic({payload:{robe:{v5AccountsPerGroup:9,v5MaxCitiesPerGroup:3}}}).ok,true);
  saved=isolated(dir).readServerConfigEffective();assert.equal(saved.robe.v5AccountsPerGroup,9);assert.equal(saved.robe.v5MaxCitiesPerGroup,3);
  assert.equal(config.writeServerConfigAtomic({payload:{robe:{v5AssignmentMode:'automatic'}}}).ok,true);assert.equal(isolated(dir).readServerConfigEffective().robe.v5AssignmentMode,'automatic');
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('invalid mode, fractional sizes and out-of-range grouping settings are rejected before saving',()=>{
 const config=require('./serverConfig');
 for(const robe of [{v5AssignmentMode:'other'},{v5AccountsPerGroup:2},{v5AccountsPerGroup:51},{v5AccountsPerGroup:6.5},{v5MaxCitiesPerGroup:0},{v5MaxCitiesPerGroup:4},{v5MaxCitiesPerGroup:1.5}]){const result=config.validateServerConfigPayload({robe});assert.equal(result.ok,false,JSON.stringify(robe));}
});
test('actual browser panel previews grouped and automatic modes, exposes editable limits and shows saved group membership',async()=>{
 const puppeteer=require('puppeteer'),html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
 const blockStart=html.indexOf('<div class="form-row" id="srvV5Fields"'),blockEnd=html.indexOf('\n          <div class="form-row">',blockStart+10);
 const scriptStart=html.indexOf('      function updateV5Options(){'),scriptEnd=html.indexOf("      workModeEl.addEventListener('change',updateV5Options);",scriptStart);
 assert(blockStart>0&&blockEnd>blockStart&&scriptStart>0&&scriptEnd>scriptStart);
 const browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-background-networking']});
 try{const page=await browser.newPage();await page.setContent('<select id="srvRobeWorkMode"><option value="v5_accounts">V5</option></select>'+html.slice(blockStart,blockEnd));
  const text=await page.evaluate(code=>{
   const box=document,workModeEl=box.querySelector('#srvRobeWorkMode'),v5Fields=box.querySelector('#srvV5Fields'),v5Summary=box.querySelector('#srvV5Summary'),v5ModeEl=box.querySelector('#srvV5AssignmentMode'),v5AccountsEl=box.querySelector('#srvV5AccountsPerGroup'),v5CitiesEl=box.querySelector('#srvV5MaxCitiesPerGroup'),v5GroupOptions=box.querySelector('#srvV5GroupOptions');
   const cityKey=x=>x.toLowerCase(),globalCitiesSelected=['A','B','C','D'],v5Weights=[];let v5Eligible=12,v5CurrentPlan=null;
   const update=eval(code+'\nupdateV5Options');
   v5ModeEl.value='shared_groups';v5AccountsEl.value='6';v5CitiesEl.value='2';update();const six=v5Summary.textContent,visible=!v5GroupOptions.hidden;
   v5Eligible=18;v5AccountsEl.value='9';update();const nine=v5Summary.textContent;
   v5CurrentPlan={mode:'shared_groups',eligibleCount:18,groupBalancePolicy:'proportional_city_count_v1',accountsPerGroup:9,maxCitiesPerGroup:2,cityCount:4,cities:globalCitiesSelected.map(label=>({label})),groups:[{accounts:Array(9),cities:['A','B']},{accounts:Array(9),cities:['C','D']}]};update();const saved=v5Summary.textContent;
   v5CitiesEl.value='3';v5Eligible=12;update();const twelve=v5Summary.textContent;
   globalCitiesSelected.push('E');v5Eligible=18;update();const eighteen=v5Summary.textContent;
   globalCitiesSelected.splice(3);v5Eligible=8;update();const eight=v5Summary.textContent;
   v5Eligible=10;update();const ten=v5Summary.textContent;
   v5ModeEl.value='automatic';update();return {six,nine,saved,twelve,eighteen,eight,ten,automatic:v5Summary.textContent,visible,hidden:v5GroupOptions.hidden};
  },html.slice(scriptStart,scriptEnd));
  assert(text.visible);assert.match(text.six,/2 grupos de 6 contas/);assert.match(text.nine,/2 grupos de 9 contas/);assert.match(text.saved,/9 contas em A \+ B/);assert(text.hidden);assert.match(text.automatic,/Automático/);
  assert.match(text.twelve,/6 contas em 2 cidades; 6 contas em 2 cidades/);assert.match(text.eighteen,/11 contas em 3 cidades; 7 contas em 2 cidades/);assert.match(text.eight,/8 contas em 3 cidades/);assert.match(text.ten,/10 contas em 3 cidades/);
  assert(html.includes("v5AssignmentMode: v5ModeEl.value==='shared_groups'?'shared_groups':'automatic'"));assert(html.includes('v5AccountsPerGroup: Number(v5AccountsEl.value)'));assert(html.includes('v5MaxCitiesPerGroup: Number(v5CitiesEl.value)'));
 }finally{await browser.close()}
});
