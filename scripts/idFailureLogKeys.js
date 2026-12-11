'use strict';
const fs=require('node:fs'),path=require('node:path');
// Read-only diagnostic access: one known JSON snapshot per registered profile.
// No caller-supplied paths, recursive scans or document images.
function add(allow,root,nome,key){
 if(!/^[\w.-]{1,180}$/.test(String(nome))||nome==='.'||nome==='..')return;
 try{
  const realRoot=fs.realpathSync(root),dir=fs.realpathSync(path.join(root,nome));
  if(!dir.startsWith(realRoot+path.sep))return;
  const latest=fs.readdirSync(dir,{withFileTypes:true})
   .filter(e=>e.isFile()&&!e.isSymbolicLink()&&/^\d{13}_failure\.json$/.test(e.name))
   .sort((a,b)=>b.name.localeCompare(a.name))[0];
  if(latest)allow['id_failure_latest_'+key]=path.join(dir,latest.name);
 }catch{}
}
module.exports={add};
