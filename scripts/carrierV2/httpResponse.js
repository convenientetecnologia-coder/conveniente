'use strict';
async function decode(response){
 let data;
 try{data=await response.json()}catch{
  const error=Error(response.status===401||response.status===403?'unauthorized':'cp2_http_invalid_json:'+response.status);
  error.retryable=response.status===200||response.status>=500;throw error;
 }
 if(!data||typeof data!=='object'||Array.isArray(data)){
  const error=Error('cp2_http_invalid_json:'+response.status);error.retryable=response.status===200||response.status>=500;throw error;
 }
 return data;
}
module.exports={decode};
