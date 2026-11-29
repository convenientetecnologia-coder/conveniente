'use strict';
function inspect(phase){
 const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
 if(document.readyState==='loading'||!document.body)return false;
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>3&&r.height>3&&s.display!=='none'&&s.visibility!=='hidden'&&!e.closest('[aria-hidden="true"]')};
 const main=document.querySelector('[role="main"]')||document.body;
 if([...main.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(visible))return false;
 const field={before_title:'titulo',before_price:'preco',before_category:'categoria',before_condition:'condicao',before_location:'localizacao',before_description:'descricao'}[phase];
 if(!field)return !!main.querySelector('input[type="file"],input,textarea,[role="combobox"]');
 return [...main.querySelectorAll('label,input,textarea,[role="combobox"],[role="textbox"]')].some(e=>visible(e)&&(norm(e.getAttribute('aria-label')).includes(field)||norm(e.innerText).includes(field)||norm(e.getAttribute('placeholder')).includes(field)));
}
async function ensure(page,phase){if(!await require('./robeCategory').wait(page,()=>page.evaluate(inspect,phase),{timeoutMs:120000}))throw Error('robe_compose_not_ready:'+phase)}
module.exports={ensure,inspect};
