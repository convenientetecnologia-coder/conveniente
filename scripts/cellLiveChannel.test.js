'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('./clusterMaster'),'utf8');
function harness(){
 const child={pid:123,port:18701,deadHandled:false,socket:{destroyed:false,connecting:false,__ctCellPid:123}};
 let timer,scans=0;
 const registry={pidAlive:()=>true,tcpListenPid(){scans++;return 123}};
 const life={isCellsStopped:()=>false,isProvenCellEntryPid(){scans++;return true},isLikelyCellListenPid:()=>false};
 const context={cellRegistry:registry,cellLifecycle:life,children:[child],isShuttingDown:false,setInterval(fn){timer=fn;return{unref(){}}},connectCellSocket(){throw Error('unexpected reconnect')},onCellDeath(){throw Error('unexpected death')},require,Date,Number};
 let helpers='';const start=source.indexOf('function cellChannelAlive(');
 if(start>=0)helpers=source.slice(start,source.indexOf('function resolveClusterSilentConsole(',start));
 const a=source.indexOf('    const watch = setInterval('),b=source.indexOf('    }, 2500);',a)+'    }, 2500);'.length;
 vm.runInNewContext(helpers+source.slice(a,b)+'\nglobalThis.statusLive=typeof cellLiveForStatus===\'function\'?cellLiveForStatus:null;',context);
 return {child,registry,life,tick:()=>timer(),scans:()=>scans,status:()=>context.statusLive?.(child)};
}
test('healthy established worker channels do not launch synchronous Windows process scans on watchdog ticks',()=>{
 const h=harness();for(let i=0;i<6;i++)h.tick();assert.equal(h.scans(),0);
});
test('status uses the proven live channel; destroyed, replaced or unbound channels require owner verification',()=>{
 const h=harness();assert.equal(h.status(),true);assert.equal(h.scans(),0);
 for(const patch of [{destroyed:true},{__ctCellPid:456},{__ctCellPid:null},{connecting:true}]){
  Object.assign(h.child.socket,{destroyed:false,connecting:false,__ctCellPid:123},patch);
  const before=h.scans();assert.equal(h.status(),true);assert.ok(h.scans()>before);
 }
});
test('a dead known PID never uses the channel shortcut',()=>{
 const h=harness();h.registry.pidAlive=()=>false;
 h.registry.tcpListenPid=()=>0;
 assert.equal(h.status(),false);
});
