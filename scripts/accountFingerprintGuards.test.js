'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./browser'),'utf8');
function realm(seed){
 const ctx=vm.createContext({});
 vm.runInContext(`window=globalThis;navigator={};document={fonts:{check:()=>true}};screen={};
 class AudioBuffer{constructor(){this.channels=[new Float32Array(64).fill(0.25),new Float32Array(64).fill(0.25)]}getChannelData(channel){if(!this.channels[channel])throw Error('channel');return this.channels[channel]}copyFromChannel(destination,channel,start=0){destination.set(this.getChannelData(channel).subarray(start,start+destination.length))}}
 window.AudioBuffer=AudioBuffer;`,ctx);
 const a=source.indexOf('function installAccountFingerprintHooks('),b=source.indexOf('\nasync function persistAlignedUa',a);
 vm.runInContext(source.slice(a,b),ctx);ctx.seed=seed;
 vm.runInContext(`installAccountFingerprintHooks({seed,audioNoise:0.00004,fonts:[],plugins:[],navigatorLanguage:'pt-BR',navigatorLanguages:['pt-BR'],timezone:'America/Sao_Paulo'});`,ctx);
 return {run:code=>vm.runInContext(code,ctx)};
}
test('audio noise is seeded, stable per channel, and repeated reads never accumulate',()=>{
 const a=realm(123),b=realm(456),c=realm(123);
 const first=Array.from(a.run('buffer=new AudioBuffer();buffer.getChannelData(0)'));
 assert.deepEqual(Array.from(a.run('buffer.getChannelData(0)')),first);
 assert.notDeepEqual(first,Array(64).fill(0.25));
 assert.deepEqual(Array.from(c.run('new AudioBuffer().getChannelData(0)')),first);
 assert.notDeepEqual(Array.from(b.run('new AudioBuffer().getChannelData(0)')),first);
 assert.notDeepEqual(Array.from(a.run('buffer.getChannelData(1)')),first);
 a.run('buffer.channels[0][0]=0.5');assert.equal(a.run('buffer.getChannelData(0)[0]'),0.5);
});
test('copyFromChannel agrees with the one-time native channel noise, including offsets and reused destinations',()=>{
 const a=realm(123);a.run('buffer=new AudioBuffer();destination=new Float32Array(12);buffer.copyFromChannel(destination,0,4)');
 const copied=Array.from(a.run('destination'));
 assert.deepEqual(copied,Array.from(a.run('buffer.getChannelData(0).slice(4,16)')));
 a.run('buffer.copyFromChannel(destination,0,4)');assert.deepEqual(Array.from(a.run('destination')),copied);
 assert.deepEqual(Array.from(a.run('buffer.getChannelData(0).slice(4,16)')),copied);
});
function args(extra,proxy='127.0.0.1:1234'){
 const a=source.indexOf('function buildAccountChromeLaunchArgs('),b=source.indexOf('\nfunction accountChromeLaunchConfig',a);
 const build=vm.runInNewContext(source.slice(a,b)+';buildAccountChromeLaunchArgs',{browserLanguageVoice:()=>({navigatorLanguage:'pt-BR'}),process:{env:{CHROME_EXTRA_ARGS:extra}}});return Array.from(build(proxy));
}
test('proxy enforces exactly one canonical WebRTC policy after any conflicting extra arguments',()=>{
 for(const extra of ['','--force-webrtc-ip-handling-policy=default --disable-gpu','--force-webrtc-ip-handling-policy default --disable-gpu','--force-webrtc-ip-handling-policy=default --force-webrtc-ip-handling-policy=default_public_interface_only']){
  const out=args(extra);assert.deepEqual(out.filter(a=>/^--force-webrtc-ip-handling-policy/i.test(a)),['--force-webrtc-ip-handling-policy=disable_non_proxied_udp']);assert.equal(out.includes('default'),false);
  if(extra.includes('--disable-gpu'))assert.ok(out.includes('--disable-gpu'));assert.ok(out.includes('--proxy-server=127.0.0.1:1234'));
 }
});
test('non-proxy launch retains its configured WebRTC choice without enabling proxy',()=>{
 const out=args('--force-webrtc-ip-handling-policy=default','');assert.ok(out.includes('--force-webrtc-ip-handling-policy=default'));assert.equal(out.some(a=>a.startsWith('--proxy-server=')),false);
});
