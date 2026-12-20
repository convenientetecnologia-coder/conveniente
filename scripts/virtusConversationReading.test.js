'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const delta = fs.readFileSync(require.resolve('./virtusDelta'), 'utf8');
function excerpt(source,start,end) {
  const a=source.indexOf(start), b=source.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a, start);
  return source.slice(a,b);
}
function reader(extra={}) {
  const script=excerpt(delta,'function __isMessengerThreadUrl(', 'function clickDelayMs(')+
    excerpt(delta,'const __DELTA_THREAD_PATH_PREFIX_RE =','function __deltaBrowserThreadPathMatchPredicate(')+
    excerpt(delta,'const lastOpenedThread =','async function openThreadByClickCore(');
  return vm.runInNewContext(script+';({waitForThreadSwitch,alignOpenThread,openThreadByClick})',{
    URL, require, randomBetween:()=>{throw Error('unexpected delay')}, ...extra
  });
}

test('one bounded pause for a different thread, no extra delay for first or already open, stop on human hold',async()=>{
  const delays=[];
  const page={url:()=>url,evaluate:async()=>true};
  let url='https://example.test/messages/';
  const h=reader({require: name => name === './uiCadence' ? { pause: async (_page, a, b, options) => {
    assert.equal(a,1800);assert.equal(b,4800);
    const bounds=require('./uiCadence').range(a,b);delays.push(delays.length?bounds.max:bounds.min);
    if(delays.length===2)page.__virtusDeltaHumanHold=true;
    options.guard();
  } } : require(name)});
  assert.ok(await h.waitForThreadSwitch(page,'100'));
  url+='t/100/';
  await h.alignOpenThread(page,'100');
  assert.ok(await h.waitForThreadSwitch(page,'100'));
  assert.deepEqual(delays,[]);
  assert.ok(await h.waitForThreadSwitch(page,'101'));
  url='https://example.test/messages/';
  await assert.rejects(h.waitForThreadSwitch(page,'102'), /virtus_human_hold/);
  assert.deepEqual(delays,[14400,38400]);
});

test('post-open positioning runs only on successful, matching conversations and never after losing the connection',async()=>{
  let opened=false,scrolls=0;
  const page={url:()=> 'https://example.test/messages/e2ee/t/100',evaluate:async()=>++scrolls};
  const h=reader({openThreadByClickCore:async()=>({ok:opened})});
  await h.openThreadByClick(page,'100');
  opened=true;
  await h.openThreadByClick(page,'1000');
  assert.equal(scrolls,0);
  await h.openThreadByClick(page,'100');
  assert.equal(scrolls,1);
  page.__ctVirtusProxySession={snapshot:()=>({state:'offline'})};
  await assert.rejects(h.alignOpenThread(page,'100'),/without_healthy/);
  assert.equal(scrolls,1);
});

test('both accepted worker paths count inbound events, after filtering, without previews, sent messages or proxy traffic',()=>{
  const src=fs.readFileSync(require.resolve('./worker'),'utf8');
  const block=excerpt(src,'const noteDirectInbound = () => {','if (fromWaitingRead) {');
  const calls=[],reactions=[];
  const ctx={ctrl:{browser:{__ctNetworkPurpose:'virtus'}},directScheduleEnabled:()=>true,
    directVirtusScheduler:{incoming:(...args)=>calls.push(args)},threadKey:'t',nome:'a',tsForWindow:100000,
    dedupMetaId:'id',directionNormalized:'inbound',op:'insertMessage',Date,
    require:id=>{assert.equal(id,'./virtusReplyCadence');return {incoming:(...args)=>reactions.push(args)}}};
  const note=vm.runInNewContext(block+';noteDirectInbound',ctx);
  note();assert.deepEqual(calls,[['a',100000,'t','id']]);
  ctx.op='updateThreadSnippet';note();
  ctx.op='upsertMessage';ctx.directionNormalized='outbound';note();
  ctx.directionNormalized='inbound';ctx.ctrl.browser.__ctVirtusProxy={};note();
  assert.equal(calls.length,1);
  assert.equal(reactions.length,2);assert.equal(reactions[0][0],'a');assert.equal(reactions[1][1],'t');
  assert.match(src,/noteDirectInbound\(\);\s*__deltaQueueActiveChatDebouncedDispatch\(/);
  assert.match(src,/if \(msg\) noteDirectInbound\(\);/);
  assert.equal((src.match(/noteDirectInbound\(\);/g)||[]).length,2);
});

test('local Chrome scrolls only the conversation, leaves the list alone and stops at the latest visible message',{timeout:30000},async()=>{
  const browser=await require('puppeteer').launch({headless:true,executablePath:require('./fileStore').findChromeStablePath(),args:['--disable-background-networking']});
  try{
    const page=await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request',req=>req.respond({status:200,contentType:'text/html',body:
      '<style>[role=grid]{overflow:auto;height:100px}[role=row]{height:300px}</style><div role="main"><div role="grid" id="list"><div role="row"><a href="/messages/t/10">test</a></div></div><div role="grid" id="chat"><div role="row">test</div></div></div>'}));
    await page.goto('http://127.0.0.1/messages/t/10');
    const h=reader();
    const position=()=>page.evaluate(()=>['list','chat'].map(id=>document.getElementById(id).scrollTop));
    await h.alignOpenThread(page,'11');assert.deepEqual(await position(),[0,0]);
    await h.alignOpenThread(page,'10');assert.deepEqual(await position(),[0,96]);
    await page.evaluate(()=>document.getElementById('chat').scrollTop=200);
    await h.alignOpenThread(page,'10');assert.deepEqual(await position(),[0,200]);
  }finally{await browser.close();}
});
