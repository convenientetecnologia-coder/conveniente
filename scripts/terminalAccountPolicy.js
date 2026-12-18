'use strict';
// Resource policy only. Closing a browser never deletes the account or its data.
function reason(flags={}){
 if(require('./recaptchaFailure').protects(flags))return 'recaptcha_error';
 const kinds={banned:true,captcha:true,marketplace_disabled:true,id_virtus:true,selfie_video:true,account_code:true};
 const result=require('./dailyTerminalCleanup').classifyTerminalDelete(flags,{deleteKinds:kinds});
 return result.delete?result.category:null;
}
module.exports={reason};
