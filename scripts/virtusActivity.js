'use strict';
class Activity {
 constructor({clock=Date.now,activeMs=60*60*1000,replyWaitMs=15000}={}){this.clock=clock;this.activeMs=activeMs;this.replyWaitMs=replyWaitMs;this.lastInboundAt=0;this.lastReplyAt=0;this.waitUntil=0;this.inbound=new Map();this.pending=new Map()}
 incoming(at,thread='default'){const now=this.clock(),key=String(thread||'default');if(!Number.isFinite(at)||at<=(this.inbound.get(key)||0)||at>now+5000||now-at>=this.activeMs)return false;this.lastInboundAt=Math.max(this.lastInboundAt,at);this.inbound.delete(key);this.inbound.set(key,at);this.pending.set(key,now+this.replyWaitMs);while(this.inbound.size>256){const oldest=this.inbound.keys().next().value;this.inbound.delete(oldest);this.pending.delete(oldest)}this.waitUntil=Math.max(...this.pending.values());return true}
 replied(thread='default'){this.lastReplyAt=this.clock();this.pending.delete(String(thread||'default'));this.waitUntil=Math.max(0,...this.pending.values())}
 complete(){this.waitUntil=0;this.lastInboundAt=0;this.pending.clear()}
 snapshot(){const now=this.clock();for(const [key,until] of this.pending)if(until<=now)this.pending.delete(key);this.waitUntil=Math.max(0,...this.pending.values());return {engaged:this.lastInboundAt>0&&now-this.lastInboundAt<this.activeMs,hotUntil:this.lastInboundAt?this.lastInboundAt+this.activeMs:0,lastInboundAt:this.lastInboundAt,lastReplyAt:this.lastReplyAt,waitUntil:this.waitUntil,waitingBriefly:now<this.waitUntil,pendingResponses:this.pending.size}}
}
module.exports={Activity};
