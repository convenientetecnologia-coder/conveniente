'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const gate=require('./accountSecurityGate');

test('Chrome: observed UAR intro with nested Continue is neither a ban nor a password form; next screen owns classification',async()=>{
 const browser=await require('puppeteer').launch({headless:true,args:['--no-sandbox']});
 try{
  const intro='<main data-testid="auth-platform-uar-intro-screen"><h1>Edmilson, proteja sua conta para continuar usando o Facebook</h1><p>Detectamos atividade suspeita na sua Conta Meta. Conclua estas etapas para protegê-la.</p><h2>O que acontecerá em seguida</h2><div role="listitem">Passe em uma verificação de segurança Confirme que esta conta é sua. Talvez possamos fazer isso automaticamente</div><div role="listitem">Criar uma nova senha Verifique se só você pode fazer login</div><div role="button" tabindex="0"><div><span><span>Continuar</span></span></div></div></main>';
  const variants=[
   {html:'<h1>Escolha uma forma de confirmar sua identidade</h1><label><input type="radio">WhatsApp</label><label><input type="radio">SMS</label><button>Continuar</button>',state:'code'},
   {html:'<h1>Crie uma nova senha</h1><p>Sua antiga senha não é mais segura</p><input type="password" name="new_password"><button>Salvar alterações</button>',state:'password'}
  ];
  for(const variant of variants){
   const page=await browser.newPage();await page.setRequestInterception(true);
   page.on('request',r=>r.respond({status:200,contentType:'text/html; charset=utf-8',body:'<body></body>'}));
   await page.goto('https://www.facebook.com/checkpoint/123/');
   await page.setContent(intro);assert.equal((await page.evaluate(gate.inspect)).state,'entry');
   assert.equal((await require('./browser').detectAccountSuspended(page)).banned,false);
   await page.evaluate(html=>{window.clicks=0;document.querySelector('[role="button"]').onclick=()=>{window.clicks++;document.body.innerHTML=html}},variant.html);
   let now=0,saved;const result=await gate.check({page,clock:()=>now,sleep:async ms=>now+=ms,persist:async(n,s)=>saved=s});
   assert.equal(result.state,variant.state);assert.equal(saved.state,variant.state);
   assert.equal(await page.evaluate(()=>window.clicks),1);
   await page.close();
  }
 }finally{await browser.close()}
});
