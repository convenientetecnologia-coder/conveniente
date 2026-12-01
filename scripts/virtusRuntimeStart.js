'use strict';
// Keep failed or obsolete starts from occupying the controller forever.
function observe(started,{current,browser,owns=ctrl=>ctrl.virtus===started,onReady=()=>{},onFailure=()=>{}}){
 return Promise.resolve(started).then(runner=>{
  const ctrl=current();
  if(!ctrl||ctrl.browser!==browser||!owns(ctrl))return;
  ctrl._deltaRunnerResolved=runner;
  onReady(runner);
 },error=>{
  const ctrl=current();
  if(!ctrl||ctrl.browser!==browser||!owns(ctrl))return;
  ctrl.virtus=null;ctrl._deltaRunnerResolved=null;ctrl.trabalhando=false;
  onFailure(error);
 });
}
module.exports={observe};
