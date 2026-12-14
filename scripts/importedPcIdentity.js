'use strict';

// Only new imports opt into this contract. Existing profiles keep their state.
const SOURCE = 'supplier_txt_pc_v1';
const clone = value => JSON.parse(JSON.stringify(value));
function fromImport({ accountFp, antiDetect, uaPresetId, preset = {} } = {}) {
  if (accountFp == null) return null;
  if (!accountFp || typeof accountFp !== 'object' || Array.isArray(accountFp)) throw Error('imported_pc_fp_invalid');
  const fp = clone(accountFp);
  if (!(fp.viewport?.width > 0 && fp.viewport?.height > 0 && fp.dpr > 0 && fp.hardwareConcurrency > 0)) throw Error('imported_pc_fp_incomplete');
  if (!antiDetect || typeof antiDetect !== 'object' || Array.isArray(antiDetect) || !antiDetect.seed || !antiDetect.webglVendor || !antiDetect.webglRenderer) throw Error('imported_pc_anti_incomplete');
  const uaString = String(fp.uaString || preset.uaString || '').trim();
  const version = (uaString.match(/Chrome\/([\d.]+)/) || [])[1];
  if (!version) throw Error('imported_pc_ua_missing');
  const major = version.split('.')[0];
  const brands = [{brand:'Not/A)Brand',version:'8'},{brand:'Chromium',version:major},{brand:'Google Chrome',version:major}];
  const uaCh = Object.assign({}, preset.uaCh || {}, {
    brands, fullVersionList:brands.map(row=>({...row,version:row.brand==='Not/A)Brand'?'8.0.0.0':version})),
    fullVersion:version, platform:'Windows', platformVersion:'10.0.0', architecture:'x86', model:'', mobile:false, bitness:'64', wow64:false
  });
  return {pcIdentitySource:SOURCE,uaPresetId:String(uaPresetId || preset.id || 'imported-pc'),uaString,uaCh,fp,antiDetect:clone(antiDetect)};
}

function runtime(manifest, fallback = {}) {
  if (manifest?.pcIdentitySource !== SOURCE) return null;
  const fp = manifest.fp || {}, anti = manifest.antiDetect || {};
  const navigatorLanguage = anti.navigatorLanguage || fallback.navigatorLanguage || 'pt-BR';
  const navigatorLanguages = Array.isArray(anti.navigatorLanguages) && anti.navigatorLanguages.length ? anti.navigatorLanguages.slice() : [navigatorLanguage];
  const hooks = {
    ...anti,
    navigatorLanguage, navigatorLanguages,
    timezone:anti.timezone || fallback.timezone || 'America/Sao_Paulo',
    acceptLanguage:anti.acceptLanguage || navigatorLanguages.join(','),
    hardwareConcurrency:fp.hardwareConcurrency,
    deviceMemory:fp.deviceMemory ?? anti.deviceMemory ?? 8,
    maxTouchPoints:fp.maxTouchPoints ?? anti.maxTouchPoints ?? 0,
    platform:fp.platform || 'Win32',
    plugins:anti.plugins || fallback.plugins || [], fonts:anti.fonts || fallback.fonts || []
  };
  return {hooks,viewport:{width:fp.viewport.width,height:fp.viewport.height,deviceScaleFactor:fp.dpr,isMobile:false,hasTouch:hooks.maxTouchPoints>0}};
}
module.exports = {SOURCE,fromImport,runtime};
