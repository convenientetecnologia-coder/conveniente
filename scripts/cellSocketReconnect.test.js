'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{EventEmitter}=require('node:events');
function fixture(){
 const text=fs.readFileSync(require.resolve('./clusterMaster'),'utf8'),start=text.indexOf('  const cellConnectInFlight ='),end=text.indexOf('  function applyFreshCellTarget',start);
 const sockets=[],timers=[],child={pid:123,port:18701,pending:new Map()},children=[child];
 class Socket extends EventEmitter{constructor(){super();this.destroyed=false;this.connecting=true}setNoDelay(){}setTimeout(){}destroy(){if(this.destroyed)return;this.destroyed=true;this.emit('close')}}
 const api=vm.runInNewContext(text.slice(start,end)+'\n({connectCellSocket,bindCellSocket})',{children,net:{connect(){const s=new Socket();sockets.push(s);return s}},isShuttingDown:false,cellRegistry:{pidAlive:()=>true},cellForensic:{append(){}},writeJsonLine:()=>true,attachLineParser(){},handleCellInbound(){},setTimeout(fn){const t={fn};timers.push(t);return t},clearTimeout(t){t.cleared=true}});
 return {...api,sockets,timers,child,children,Socket};
}
test('overlapping connection attempts share one socket and a live link is reused',async()=>{
 const f=fixture(),a=f.connectCellSocket(f.child,0),b=f.connectCellSocket(f.child,0);assert.equal(a,b);assert.equal(f.sockets.length,1);
 f.sockets[0].connecting=false;f.sockets[0].emit('connect');assert.equal(await a,true);assert.equal(await f.connectCellSocket(f.child,0),true);assert.equal(f.sockets.length,1);
});
test('closing a replaced socket cannot start a reconnect storm',()=>{
 const f=fixture(),old=new f.Socket(),next=new f.Socket();f.bindCellSocket(f.child,0,old);f.bindCellSocket(f.child,0,next);
 assert.equal(old.destroyed,true);assert.equal(f.child.socket,next);assert.equal(f.timers.length,0);
 next.destroy();assert.equal(f.timers.length,1);assert.equal(f.child.socket,null);
});
test('a pending retry does not replace a link that another path already restored',()=>{
 const f=fixture(),old=new f.Socket(),next=new f.Socket();f.bindCellSocket(f.child,0,old);old.destroy();f.bindCellSocket(f.child,0,next);f.timers[0].fn();
 assert.equal(f.sockets.length,0);assert.equal(f.child.socket,next);
});
test('a freshly spawned target and its registry slot share the authoritative socket',()=>{
 const f=fixture(),fresh={pid:456,port:18701},sock=new f.Socket();f.bindCellSocket(fresh,0,sock);
 assert.equal(f.child.socket,sock);assert.equal(fresh.socket,sock);assert.equal(f.child.netSend,fresh.netSend);
 const replacement=new f.Socket();f.bindCellSocket(f.child,0,replacement);assert.equal(f.child.socket,replacement);assert.equal(f.timers.length,0);
 replacement.destroy();assert.equal(f.timers.length,1);
});

test('a replacement worker does not reuse the old process socket',async()=>{
 const f=fixture(),old=new f.Socket();f.bindCellSocket(f.child,0,old);
 const fresh={pid:456,port:18701},pending=f.connectCellSocket(fresh,0);assert.equal(f.sockets.length,1);
 f.sockets[0].connecting=false;f.sockets[0].emit('connect');assert.equal(await pending,true);assert.equal(old.destroyed,true);assert.equal(f.timers.length,0);
});
