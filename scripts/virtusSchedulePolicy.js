'use strict';
const {createHash}=require('node:crypto');
const MINUTE=60000,DAY=1440*MINUTE;
const localTime=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const DAWN=[[30,55],[80,130],[140,210]],TRANSITION=[[15,30],[45,75],[90,140]];
const BUSINESS=[[10,22],[28,50],[55,85]],EVENING=[[15,30],[40,65],[75,115]];
function businessWindow(now){const [hour,minute,second]=localTime.format(now).split(':').map(Number);return {active:hour>=6&&hour<22,start:now-((hour*60+minute)-360)*MINUTE-second*1000-now%1000};}

// The file stores only timestamps and one-way event keys. Never publish this list in /api/status.
function eventKey(at,thread,id){
 const stable=id ? ['id',String(id)] : ['time',String(thread),at];
 return createHash('sha256').update(JSON.stringify(stable)).digest('hex').slice(0,32);
}
class Policy {
 constructor({state={},clock=Date.now,random=Math.random,sessionConfig=()=>({})}={}){
  this.clock=clock;this.random=random;const safe=state?.version===1?state:{};
  this.state={version:1,emptyStreak:Math.max(0,Math.min(3,Math.floor(Number(safe.emptyStreak)||0))),phase:['rest','hot','checking'].includes(safe.phase)?safe.phase:'new'};
  for(const key of ['nextOpenAt','hotUntil','hotMinUntil','lastInboundAt','lastCheckAt','workDeferredUntil'])this.state[key]=Number.isFinite(safe[key])&&safe[key]>=0?safe[key]:0;
  this.state.lastInteractionAt=Number(safe.lastInteractionAt)||this.state.lastInboundAt;
  this.state.businessClampStart=Number(safe.businessClampStart)||0;
  this.state.hotWindowVersion=2;
  const legacyHot=safe.hotWindowVersion!==2&&this.state.hotUntil>0;
  if(legacyHot)this.state.hotUntil=Math.min(this.state.hotUntil,this.state.lastInteractionAt+60*MINUTE);
  if(!this.state.hotMinUntil&&this.state.hotUntil>0&&this.state.lastInboundAt>0){
   this.state.hotMinUntil=Math.min(this.state.hotUntil,this.state.lastInboundAt+35*MINUTE);
  }
  this.events=new Map();
  this.expiresAt=Infinity;
  const now=this.clock();
  for(const row of Array.isArray(safe.inboundEvents24h)?safe.inboundEvents24h:[]){
   if(!Array.isArray(row))continue;
   const [at,id]=row;
   if(!Number.isSafeInteger(at)||at<=0||at<=now-DAY||at>now+5000||typeof id!=='string'||!/^[\da-f]{32}$/.test(id))continue;
   this.events.set(id,at);
   this.expiresAt=Math.min(this.expiresAt,at+DAY);
  }
  this.historyDirty=legacyHot||(safe.inboundCount24h??0)!==this.events.size||(safe.inboundEvents24h?.length??0)!==this.events.size;
  for(const key of ['sessionOpenedAt','sessionUntil','sessionRhythmVersion','sessionBand','sessionConfig','restRobeAt','restRobeMs','restKind','nightKey','morningKey','lastClosedAt','postBatchAt','postBatchRange','postBatchUntil'])if(safe[key]!==undefined)this.state[key]=safe[key];
  this.rhythm=new (require('./virtusSessionRhythm').SessionRhythm)({state:this.state,clock,random,config:sessionConfig});
 }
 draw(min,max){return min+Math.floor(Math.max(0,Math.min(1-Number.EPSILON,Number(this.random())||0))*(max-min+1));}
 prune(now=this.clock()){
  if(now<this.expiresAt)return;
  this.expiresAt=Infinity;
  for(const [id,at] of this.events){
   if(at<=now-DAY){this.events.delete(id);this.historyDirty=true;}
   else this.expiresAt=Math.min(this.expiresAt,at+DAY);
  }
 }
 reconcileRest(now=this.clock()){
  if(this.rhythm.enabled()){this.rhythm.reconcileRest();this.historyDirty=this.historyDirty||this.state.rhythmDirty===true;return;}
  const w=businessWindow(now);if(!w.active||this.state.phase!=='rest'||this.state.nextOpenAt<=now)return false;
  if(this.state.lastCheckAt<w.start&&this.state.nextOpenAt>w.start+15*MINUTE&&this.state.businessClampStart!==w.start){
   this.state.nextOpenAt=Math.max(now,w.start+this.draw(5*MINUTE,15*MINUTE));this.state.businessClampStart=w.start;this.historyDirty=true;return true;
  }
  if(this.state.nextOpenAt>now+16*MINUTE){this.state.nextOpenAt=now+this.draw(8*MINUTE,16*MINUTE);this.historyDirty=true;return true;}
  return false;
 }
 snapshot(){this.prune();this.reconcileRest();if(this.rhythm.enabled())this.rhythm.syncOpen();if(this.state.rhythmDirty){delete this.state.rhythmDirty;this.historyDirty=true;}return {...this.state,inboundCount24h:this.events.size};}
 serialize(){return {...this.snapshot(),inboundEvents24h:Array.from(this.events,([id,at])=>[at,id])};}
 nextColdDelayMs(now=this.clock()){
  this.prune(now);
  if(businessWindow(now).active)return this.draw(8*MINUTE,16*MINUTE);
  const [hour,minutes,seconds]=localTime.format(now).split(':').map(Number);
  const ranges=hour<7?DAWN:hour<8?TRANSITION:hour<20?BUSINESS:EVENING;
  const [low,high]=ranges[Math.max(0,this.state.emptyStreak-1)];
  const priority=this.events.size>=2;
  const cap=priority&&hour>=8&&hour<23?40:Infinity;
  const delay=this.draw(Math.min(low,cap)*MINUTE,Math.min(high,cap)*MINUTE);
  // At the morning boundary do not leave a still-priority account asleep past 08:40.
  if(priority&&hour<8){
   const untilEight=((8-hour)*60-minutes)*MINUTE-seconds*1000-now%1000;
   let count=0;
   for(const at of this.events.values()){
    if(at>now+untilEight-DAY&&++count>=2)return Math.min(delay,untilEight+40*MINUTE);
   }
  }
  return delay;
 }
 mayOpen(){if(this.rhythm.enabled())return this.rhythm.mayOpen();this.reconcileRest();return this.clock()>=this.state.nextOpenAt;}
 deferInitial(){if(this.state.phase==='new'){this.state.nextOpenAt=this.clock()+this.draw(2000,15000);this.state.phase='rest';}return this.state.nextOpenAt;}
 hotActive(now=this.clock()){
  this.prune(now);
  // Both inbound and confirmed outbound renew the continuous window.
  return now<this.state.hotUntil;
 }
 interaction(at=this.clock()){
  const now=this.clock();if(!Number.isFinite(at)||at>now+5000||now-at>5*MINUTE)return false;
  this.state.lastInteractionAt=Math.max(this.state.lastInteractionAt||0,at);
  if(this.rhythm.enabled()){this.state.emptyStreak=0;this.historyDirty=true;return this.rhythm.interaction();}
  this.state.hotUntil=Math.max(this.state.hotUntil,now+this.draw(45*MINUTE,60*MINUTE));this.state.hotMinUntil=this.state.hotUntil;
  this.state.nextOpenAt=0;this.state.emptyStreak=0;this.state.phase='hot';this.historyDirty=true;return true;
 }
 opened(startedAt){if(this.rhythm.enabled()){this.rhythm.opened(startedAt);return;}this.state.phase=this.hotActive()?'hot':'checking';this.state.nextOpenAt=0;}
 deferWork(until){this.state.workDeferredUntil=Math.max(this.state.workDeferredUntil,until);}
 incoming(at,key='default',messageId){
  const now=this.clock();this.prune(now);
  if(!Number.isSafeInteger(at)||at<=0||at>now+5000||now-at>=DAY)return false;
  const id=eventKey(at,key,messageId);
  if(this.events.has(id))return false;
  this.events.set(id,at);this.expiresAt=Math.min(this.expiresAt,at+DAY);this.historyDirty=true;
  // A newly discovered backlog also starts negotiation during the working day.
  if(!this.rhythm.enabled()&&!businessWindow(now).active&&(now-at>=30*MINUTE||at<this.state.lastInboundAt))return false;
  this.state.lastInboundAt=Math.max(at,this.state.lastInboundAt);
  return this.interaction(now);
 }
 checked({ready=false,pending=false,busy=false,robeAt=0,postedAt=0}={}){
  const now=this.clock();if(!ready||busy)return {close:false,reason:busy?'work_pending':'inbox_unconfirmed'};
  this.state.lastCheckAt=now;
  if(pending){this.state.emptyStreak=0;return {close:false,reason:'messages_pending'};}
  if(this.rhythm.enabled())return this.rhythm.shouldRest({robeAt,postedAt});
  if(this.state.phase==='hot'){
   if(this.hotActive(now))return {close:false,reason:'hot_session'};
   this.state.emptyStreak=0;this.state.hotUntil=0;this.state.hotMinUntil=0;
  }
  this.state.emptyStreak=Math.min(3,this.state.emptyStreak+1);
  this.state.nextOpenAt=now+this.nextColdDelayMs(now);this.state.phase='rest';return {close:true,reason:'confirmed_idle',nextOpenAt:this.state.nextOpenAt};
 }
 closed(decision){if(this.rhythm.enabled()){this.rhythm.closed(decision);this.historyDirty=true;}}
 retry(){this.state.phase='rest';this.state.nextOpenAt=this.clock()+this.draw(MINUTE,3*MINUTE);return this.state.nextOpenAt;}
 resumeSoon(){this.state.nextOpenAt=this.clock()+this.draw(2000,8000);this.state.phase='rest';return this.state.nextOpenAt;}
}
module.exports={Policy};
