'use strict';
// Per-account passive visits are paced from actual chair release, never from
// the beginning of a queue wait. Ready replies/final collection are not visits.
class VisitCadence {
 constructor({clock=Date.now,random=Math.random}={}){this.clock=clock;this.random=random;this.lastReleasedAt=0;this.nextVisitAt=0;this.nextBackgroundReadAt=0;this.intervalMs=0;}
 released({engaged=false,policy=null,override,at=this.clock()}={}){
  const target=Number(engaged?policy?.hotIntervalMs:policy?.coldIntervalMs)||0;
  const jitter=60000+Math.floor(Math.max(0,Math.min(1,Number(this.random())||0))*120000);
  this.intervalMs=override??Math.max(engaged?jitter:60000,Math.min(1800000,target));
  this.lastReleasedAt=at;this.nextVisitAt=at+this.intervalMs;this.nextBackgroundReadAt=at+(override??jitter);
 }
 snapshot(){return {lastReleasedAt:this.lastReleasedAt,nextVisitAt:this.nextVisitAt,nextBackgroundReadAt:this.nextBackgroundReadAt,intervalMs:this.intervalMs,remainingMs:Math.max(0,this.nextVisitAt-this.clock()),backgroundRemainingMs:Math.max(0,this.nextBackgroundReadAt-this.clock())};}
}
module.exports={VisitCadence};
