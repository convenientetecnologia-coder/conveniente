'use strict';
const MINUTE=60000;
class Policy {
 constructor({state={},clock=Date.now,random=Math.random}={}){
  this.clock=clock;this.random=random;const safe=state?.version===1?state:{};
  this.state={version:1,emptyStreak:Math.max(0,Math.min(3,Math.floor(Number(safe.emptyStreak)||0))),phase:['rest','hot','checking'].includes(safe.phase)?safe.phase:'new'};
  for(const key of ['nextOpenAt','hotUntil','hotMinUntil','lastInboundAt','lastCheckAt','workDeferredUntil'])this.state[key]=Number.isFinite(safe[key])&&safe[key]>=0?safe[key]:0;
  if(!this.state.hotMinUntil&&this.state.hotUntil>0&&this.state.lastInboundAt>0){
   this.state.hotMinUntil=Math.min(this.state.hotUntil,this.state.lastInboundAt+35*MINUTE);
  }
  this.inbound=new Map();
 }
 draw(min,max){return min+Math.floor(Math.max(0,Math.min(1-Number.EPSILON,Number(this.random())||0))*(max-min+1));}
 snapshot(){return {...this.state};}
 mayOpen(){return this.clock()>=this.state.nextOpenAt;}
 deferInitial(){if(this.state.phase==='new'){this.state.nextOpenAt=this.clock()+this.draw(2000,15000);this.state.phase='rest';}return this.state.nextOpenAt;}
 hotActive(now=this.clock()){
  const {hotUntil,hotMinUntil,lastInboundAt}=this.state;
  return now<hotUntil&&(now<hotMinUntil||now-lastInboundAt<25*MINUTE);
 }
 opened(){this.state.phase=this.hotActive()?'hot':'checking';this.state.nextOpenAt=0;}
 deferWork(until){this.state.workDeferredUntil=Math.max(this.state.workDeferredUntil,until);}
 incoming(at,key='default'){
  const now=this.clock();if(!Number.isFinite(at)||at<=0||at>now+5000||now-at>=30*MINUTE||at<=(this.inbound.get(key)||0))return false;
  this.inbound.delete(key);this.inbound.set(key,at);while(this.inbound.size>256)this.inbound.delete(this.inbound.keys().next().value);
  if(at<=this.state.lastInboundAt&&this.state.hotUntil>now)return false;
  const continuing=this.hotActive(now);
  if(!continuing)this.state.hotMinUntil=now+this.draw(35*MINUTE,45*MINUTE);
  this.state.hotUntil=Math.max(continuing?this.state.hotUntil:0,now+this.draw(45*MINUTE,90*MINUTE));
  this.state.lastInboundAt=Math.max(at,this.state.lastInboundAt);this.state.nextOpenAt=0;this.state.emptyStreak=0;this.state.phase='hot';return true;
 }
 checked({ready=false,pending=false,busy=false}={}){
  const now=this.clock();if(!ready||busy)return {close:false,reason:busy?'work_pending':'inbox_unconfirmed'};
  this.state.lastCheckAt=now;
  if(pending){if(this.state.phase!=='hot')this.incoming(now,'pending');return {close:false,reason:'messages_pending'};}
  if(this.state.phase==='hot'){
   if(this.hotActive(now))return {close:false,reason:'hot_session'};
   this.state.emptyStreak=0;this.state.hotUntil=0;this.state.hotMinUntil=0;
  }
  this.state.emptyStreak=Math.min(3,this.state.emptyStreak+1);const ranges=[[15,30],[45,75],[90,140]],range=ranges[Math.min(2,this.state.emptyStreak-1)];
  this.state.nextOpenAt=now+this.draw(range[0]*MINUTE,range[1]*MINUTE);this.state.phase='rest';return {close:true,reason:'confirmed_idle',nextOpenAt:this.state.nextOpenAt};
 }
 retry(){this.state.phase='rest';this.state.nextOpenAt=this.clock()+this.draw(MINUTE,3*MINUTE);return this.state.nextOpenAt;}
 resumeSoon(){this.state.nextOpenAt=this.clock()+this.draw(2000,8000);this.state.phase='rest';return this.state.nextOpenAt;}
}
module.exports={Policy};
