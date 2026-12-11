'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{add}=require('./idFailureLogKeys');
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'id-failure-log-')),files=[],dirs=[];
 return {root,dir:n=>{const dir=path.join(root,n);fs.mkdirSync(dir);dirs.push(dir);return dir},write:(dir,n)=>{const file=path.join(dir,n);fs.writeFileSync(file,'{}');files.push(file);return file},close:()=>{for(const file of files.reverse())fs.unlinkSync(file);for(const dir of dirs.reverse())fs.rmdirSync(dir);fs.rmdirSync(root)}};
}
test('only the latest timestamped failure JSON is exposed for the requested known profile',()=>{
 const f=fixture();try{const dir=f.dir('city-123');f.write(dir,'1796946963570_failure.json');const latest=f.write(dir,'1796948940478_failure.json');f.write(dir,'1796949940478_failure.png');f.write(dir,'credentials.json');const other=f.dir('other-456');f.write(other,'1796949940478_failure.json');const allow={};add(allow,f.root,'city-123','city-123');assert.deepEqual(allow,{'id_failure_latest_city-123':latest});}finally{f.close()}
});
test('missing snapshots and path traversal never add a path',()=>{
 const f=fixture();try{f.dir('city-123');for(const nome of ['city-123','unknown-456','..','.','../outside','city/../outside','C:\\outside']){const allow={};add(allow,f.root,nome,'fixture');assert.deepEqual(allow,{});}}finally{f.close()}
});
