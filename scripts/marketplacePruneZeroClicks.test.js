'use strict';

const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { before, after, test } = require('node:test');
const puppeteer = require('puppeteer');
const { pruneZeroClicks, parseListingLabel } = require('./marketplacePruneZeroClicks');
const { normalizeTitle } = require('./publishedHistory');

const SELLING = 'https://www.facebook.com/marketplace/you/selling';
const DAY = 86_400_000;
const label = (title, date, clicks = '0') => `${title}, R$896, Em estoque, Anunciado em ${date}, Anunciado no Marketplace, ${clicks} cliques no classificado`;
const localDate = daysBefore => new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit'
}).format(Date.now() - daysBefore * DAY);

const fixtures = {
  old: { id: 'old', title: 'Antigo e sem cliques', date: localDate(4), clicks: '0' },
  second: { id: 'second', title: 'Outro antigo', date: localDate(3), clicks: '0' },
  third: { id: 'third', title: 'Mais antigo ainda', date: localDate(7), clicks: '0' },
  today: { id: 'today', title: 'Hoje sem cliques', date: localDate(0), clicks: '0' },
  yesterday: { id: 'yesterday', title: 'Ontem sem cliques', date: localDate(1), clicks: '0' },
  engaged: { id: 'engaged', title: 'Antigo com clique', date: localDate(6), clicks: '1' },
  unknown: { id: 'unknown', title: 'Cliques indisponíveis', date: localDate(7), clicks: '—' }
};

function html(items, options) {
  const cards = items.map(item => `
    <article id="${item.id}">
      <div aria-label="${label(item.title, item.date, item.clicks)}" role="button">${item.title}</div>
      <div><div role="button" aria-expanded="false" ${options.blockedId===item.id?'aria-disabled="true"':''} aria-label="Mais opções para ${item.title}" onclick="if(event.isTrusted)showMenu('${item.id}', this)">Mais opções</div></div>
    </article>`).join('');
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><style>
    body { font:16px Arial; margin: 20px; }
    article { height:90px; margin:12px; border:1px solid; }
    ${options.hoverOnly?'article:not(:hover) [aria-label^="Mais opções"] {display:none}':''}
    [role=button],[role=menuitem] { padding:7px; width:max-content; cursor:pointer; }
    [role=menu],[role=dialog] { position:fixed; inset:20% auto auto 33%; background:white; border:1px solid; padding:24px; z-index:20; }
  </style><main>${cards}</main><div id="overlay"></div><script>
    const items=${JSON.stringify(items)}, settings=${JSON.stringify(options)};
    const events=[];
    const overlay=document.querySelector('#overlay');
    let current, button;
    function showMenu(id, control) {
      current=items.find(item=>item.id===id);button=control;
      events.push('menu:'+id);button.setAttribute('aria-expanded','true');
      overlay.innerHTML='<div role="menu"><div role="menuitem">Editar classificado</div><div role="menuitem" onclick="if(event.isTrusted)showConfirm()">Excluir classificado</div></div>';
    }
    function showConfirm() {
      events.push('option:'+current.id);button.setAttribute('aria-expanded','false');
      const title=settings.mismatch?'Classificado de outra conta':current.title;
      overlay.innerHTML='<div role="dialog" aria-modal="true"><h2>'+(settings.genericHeading?'Excluir classificado':'Tem certeza de que você quer excluir esse classificado?')+'</h2>'+(settings.titleAbsent?'':(settings.titleDiv?'<div>':'<span dir="auto">')+title+(settings.titleDiv?'</div>':'</span>'))+'<div aria-hidden="true"><div role="button" aria-label="Excluir" aria-disabled="true" onclick="hiddenClick()">Excluir</div></div><div role="button" aria-label="Cancelar" '+(settings.hiddenCancel?'aria-hidden="true"':'')+'>Cancelar</div><div role="button" aria-label="Excluir" id="confirm" '+(settings.disabled?'aria-disabled="true" ':'')+'onclick="if(event.isTrusted)removeCurrent()">Excluir</div></div>';
      if(settings.changed)document.querySelector('#'+current.id+' [aria-label]').setAttribute('aria-label',document.querySelector('#'+current.id+' [aria-label]').getAttribute('aria-label').replace('0 cliques','1 cliques'));
    }
    function removeCurrent() {
      events.push('confirm:'+current.id);
      if(settings.unconfirmed){overlay.innerHTML='';return;}
      if(!settings.retainCard)document.getElementById(current.id).remove();
      if(settings.refreshList)document.querySelectorAll('main [aria-label]').forEach(el=>{if(el.getAttribute('aria-label').includes('Anunciado em '))el.setAttribute('aria-label',el.getAttribute('aria-label').replace('0 cliques','2 cliques'));});
      overlay.innerHTML=settings.survey?'<div role="dialog" aria-modal="true"><h2>Excluir classificado</h2><h2>Você vendeu esse item?</h2><div role="button" aria-label="Fechar" onclick="closeSurvey()">×</div></div>':'';
    }
    function closeSurvey(){events.push('survey:'+current.id);overlay.innerHTML='';}
    function hiddenClick(){events.push('hidden-clicked');}
    window.fixtureEvents=events;
  </script></html>`;
}

let browser;
before(async () => {
  const executablePath = require('./fileStore').findChromeStablePath();
  browser = await puppeteer.launch({ executablePath, headless: true, args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP *.facebook.com 127.0.0.1'] });
});
after(async () => { await browser?.close(); });

async function withFixture(items, settings, exercise, url = SELLING) {
  const page = await browser.newPage();
  try {
    const body = html(items, settings);
    await page.setRequestInterception(true);
    page.on('request', request => {
      const operation = request.isNavigationRequest() && request.url() === url
        ? request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body })
        : request.abort();
      operation.catch(() => {});
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    let offset = 0;
    const events = [];
    const run = overrides => pruneZeroClicks(page, {
      account: 'test_account', confirmed: true, random: () => 0, clock: () => Date.now() + offset,
      accountManifest: { createdAt: Date.now() - 8 * DAY },
      config: { minItems: 2, maxItems: 6 },
      publishedHistoryStore: { read: async now => [{ title: normalizeTitle(fixtures.yesterday.title), publishedAt: now - 12 * 3600000 }] },
      // Full duration advances on the virtual clock; yield briefly for CDP.
      wait: async ms => { offset += ms; await sleep(Math.min(ms, 5)); },
      onEvent: row => events.push(row), ...overrides
    });
    await exercise({ run, events, page, actions: () => page.evaluate(() => window.fixtureEvents) });
  } finally { await page.close(); }
}

test('accounts younger than seven days never open a deletion menu', async () => {
  await withFixture([fixtures.old], {}, async ({ run, actions }) => {
    const result = await run({ accountManifest: { createdAt: Date.now() - 6 * DAY } });
    assert.equal(result.reason, 'account_younger_than_7_days');
    assert.equal(result.deleted, 0);
    assert.deepEqual(await actions(), []);
  });
});

test('date parser uses São Paulo civil days, resolves New Year, and rejects malformed counts', () => {
  const january = Date.parse('2027-01-02T02:59:00Z'); // 01/01 23:59 in São Paulo.
  assert.deepEqual(parseListingLabel(label('Peça, título com vírgula', '30/12'), january), { clicks: 0, date: '2026-12-30', ageDays: 2 });
  assert.equal(parseListingLabel(label('Peça', '31/12'), january).ageDays, 1);
  assert.equal(parseListingLabel(label('Peça', '01/01'), january).ageDays, 0);
  assert.equal(parseListingLabel(label('Peça', '31/02'), january), null);
  assert.equal(parseListingLabel(label('Peça', '30/12', '1,000'), january), null);
  assert.equal(parseListingLabel(label('Peça', '30/12', '0,0'), january), null);
  assert.equal(parseListingLabel(label('Peça', '30/12', '—'), january), null);
  assert.equal(parseListingLabel(label('Peça', '30/12', '1'), january).clicks, 1);
});

test('unconfirmed, 35% branch and a different route leave the DOM untouched', async () => {
  await withFixture([fixtures.old], {}, async ({ run, actions, events }) => {
    assert.equal((await run({ confirmed: false })).reason, 'publication_unconfirmed');
    assert.equal((await run({ random: () => .65 })).reason, 'not_selected');
    assert.deepEqual(events, []);
    assert.deepEqual(await actions(), []);
  });
  await withFixture([fixtures.old], {}, async ({ run, actions }) => {
    assert.equal((await run()).reason, 'not_on_selling');
    assert.deepEqual(await actions(), []);
  }, 'https://www.facebook.com/marketplace/you/selling/pending');
});

test('only eligible cards are deleted, caps the target and closes the survey', async () => {
  const listings = [fixtures.today, fixtures.engaged, fixtures.old, fixtures.yesterday, fixtures.second, fixtures.third, fixtures.unknown];
  await withFixture(listings, { survey: true }, async ({ run, events, actions }) => {
    assert.deepEqual(await run(), { deleted: 2, target: 2, reason: 'target_reached' });
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old','survey:old','menu:second','option:second','confirm:second','survey:second']);
    assert.deepEqual(events.map(event => event.step), ['prune_zero_clicks_start', 'prune_zero_clicks_item_deleted', 'prune_zero_clicks_item_protected', 'prune_zero_clicks_item_deleted', 'prune_zero_clicks_done']);
    assert.equal(events[0].budgetMs, 600000);
    assert.equal(events[1].clicks, 0);
    assert.equal(events[1].title, fixtures.old.title);
    assert.equal(events[1].proof, 'removed_and_survey');
    assert.match(events[1].date, /^\d{4}-\d{2}-\d{2}$/);
  });
});

test('D-1 under 18 hours stays protected even with three engaged listings; D-2 remains eligible', async () => {
  const engagedYesterday = [1, 2, 3].map(n => ({ id: `engaged${n}`, title: `Ontem com clique ${n}`, date: localDate(1), clicks: '1' }));
  await withFixture([fixtures.today, fixtures.yesterday, ...engagedYesterday, fixtures.old, fixtures.second], {}, async ({ run, events, actions }) => {
    assert.equal((await run()).deleted, 2);
    assert.equal(events[0].minAgeHours, 18);
    const protectedItem = events.find(event => event.step === 'prune_zero_clicks_item_protected');
    assert.equal(protectedItem.reason, 'D1_under_18h');
    assert.equal((await actions()).some(action => action.includes(':yesterday') || action.includes(':today')), false);
  });
});

test('D-1 at 18 hours is eligible without requiring engaged listings and today stays protected', async () => {
  await withFixture([fixtures.today, fixtures.yesterday, fixtures.second], {}, async ({ run, events, actions }) => {
    assert.equal((await run({ publishedHistoryStore: { read: async now => [{ title: normalizeTitle(fixtures.yesterday.title), publishedAt: now - 18 * 3600000 }] } })).deleted, 2);
    assert.deepEqual(events.filter(event => event.step === 'prune_zero_clicks_item_deleted').map(event => event.title), [fixtures.yesterday.title, fixtures.second.title]);
    assert.equal((await actions()).some(action => action.includes(':today')), false);
  });
});

test('damaged publication history blocks deletion before opening any menu', async () => {
  await withFixture([fixtures.yesterday, fixtures.old], {}, async ({ run, actions }) => {
    const result = await run({ publishedHistoryStore: { read: async () => { throw new Error('bad history'); } } });
    assert.equal(result.deleted, 0);
    assert.equal(result.reason, 'prune_error');
    assert.deepEqual(await actions(), []);
  });
});

test('without a survey, uses stable disappearance while neighboring cards persist', async () => {
  await withFixture([fixtures.today, fixtures.old], {}, async ({ run, events, actions }) => {
    assert.deepEqual(await run(), { deleted: 1, target: 2, reason: 'no_eligible_card' });
    assert.equal(events[1].proof, 'removed_from_list');
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old']);
  });
});

for (const [settings, reason] of [
  [{ mismatch: true }, 'confirmation_title_mismatch'],
  [{ changed: true }, 'card_changed'],
  [{ disabled: true }, 'confirm_not_ready']
]) {
  test(`blocks unsafe confirmation (${reason})`, async () => {
    await withFixture([fixtures.old, fixtures.second], settings, async ({ run, events, actions }) => {
      assert.equal((await run()).reason, reason);
      assert.deepEqual(await actions(), ['menu:old','option:old']);
      assert.equal(events.at(-1).deleted, 0);
      assert.equal(events.at(-1).possibleUnconfirmedDeletion, false);
    if (settings.disabled) assert.equal(events.at(-1).detail, 'confirmation_button_not_clickable');
    });
  });
}

test('an unanswered delete counts as unconfirmed and is never replayed', async () => {
  await withFixture([fixtures.old, fixtures.second], { unconfirmed: true }, async ({ run, events, actions }) => {
    assert.deepEqual(await run(), { deleted: 0, target: 2, reason: 'deletion_unconfirmed' });
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old']);
    assert.equal(events.at(-1).possibleUnconfirmedDeletion, true);
  });
});

test('deadline expires before another click and aborts the rest of the session', async () => {
  await withFixture([fixtures.old, fixtures.second], {}, async ({ run, events, actions }) => {
    let current = Date.now();
    assert.equal((await run({ clock: () => current, wait: async () => { current += 600_000; } })).reason, 'time_budget');
    assert.deepEqual(await actions(), []);
    assert.equal(events.at(-1).elapsedMs, 600_000);
  });
});

test('the ten-minute window completes the upper draw at the paced intervals without opening a seventh card', async () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ ...fixtures.old, id: 'candidate' + i, title: 'Candidato ' + i }));
  await withFixture(items, { survey: true }, async ({ run, actions }) => {
    const draws = [.34, .999999];
    const result = await run({ random: () => draws.shift() ?? 0 });
    assert.deepEqual(result, { deleted: 6, target: 6, reason: 'target_reached' });
    assert.equal((await actions()).filter(action => action.startsWith('confirm:')).length, 6);
    assert.ok(!(await actions()).some(action => action.endsWith(':candidate6')));
  });
});

test('blocks duplicate titles before opening a deletion menu', async () => {
  await withFixture([fixtures.old, { ...fixtures.second, title: fixtures.old.title }], {}, async ({ run, actions }) => {
    assert.equal((await run()).reason, 'ambiguous_listing_title');
    assert.deepEqual(await actions(), []);
  });
});

test('the exact temporary-block warning stops before any deletion click', async () => {
  await withFixture([fixtures.old], {}, async ({ run, page, actions }) => {
    await page.evaluate(() => { const h = document.createElement('h1'); h.textContent = 'Você está bloqueado temporariamente'; document.body.prepend(h); });
    const result = await run();
    assert.equal(result.reason, 'rate_limited');
    assert.equal(result.deleted, 0);
    assert.deepEqual(await actions(), []);
  });
});

test('temporary-block words inside a listing are not an interface block', async () => {
  await withFixture([fixtures.old], { survey: true }, async ({ run, page }) => {
    await page.evaluate(() => { const h = document.createElement('h2'); h.textContent = 'Você está temporariamente bloqueado'; document.querySelector('article').append(h); });
    const result = await run();
    assert.notEqual(result.reason, 'rate_limited');
    assert.equal(result.deleted, 1);
  });
});

test('an explicit visible rate limit stops before opening a listing menu', async () => {
  await withFixture([fixtures.old], {}, async ({ run, page, actions }) => {
    await page.evaluate(() => { const h=document.createElement('h1');h.textContent='Limitamos a frequência com que você pode usar este recurso';document.body.prepend(h); });
    const result=await run();
    assert.equal(result.reason,'rate_limited');
    assert.equal(result.deleted,0);
    assert.deepEqual(await actions(),[]);
  });
});

test('accepts the production web.facebook.com alias, with the exact seller path only', async () => {
  await withFixture([fixtures.today, fixtures.old], { survey: true }, async ({ run, events }) => {
    assert.equal((await run()).deleted, 1);
    assert.equal(events[1].proof, 'removed_and_survey');
  }, 'https://web.facebook.com/marketplace/you/selling');
  await withFixture([fixtures.old], {}, async ({ run, actions }) => {
    assert.deepEqual(await run(), { skipped: true, deleted: 0, reason: 'not_on_selling', surface: 'seller_dashboard' });
    assert.deepEqual(await actions(), []);
  }, 'https://web.facebook.com/marketplace/you/dashboard');
});


test('uses the visible exact confirmation even if the Cancel twin is hidden', async () => {
  await withFixture([fixtures.today, fixtures.old], { survey: true, hiddenCancel: true }, async ({ run, actions }) => {
    assert.equal((await run()).deleted, 1);
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old','survey:old']);
  });
});


test('skips a disabled card menu and scrolls to a different eligible card', async () => {
  const filler = Array.from({ length: 10 }, (_, i) => ({ ...fixtures.today, id: 'recent'+i, title: 'Recente '+i }));
  await withFixture([fixtures.old, ...filler, fixtures.second], { survey: true, blockedId: 'old' }, async ({ run, events, actions }) => {
    assert.equal((await run()).deleted, 1);
    assert.equal(events[1].step, 'prune_zero_clicks_item_skipped');
    assert.equal(events[1].detail, 'card_menu_disabled');
    assert.deepEqual(await actions(), ['menu:second','option:second','confirm:second','survey:second']);
  });
});


test('confirms the same listing when the dialog uses a generic Excluir classificado heading', async () => {
  await withFixture([fixtures.today, fixtures.old], { survey: true, genericHeading: true }, async ({ run, actions }) => {
    assert.equal((await run()).deleted, 1);
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old','survey:old']);
  });
});


test('reveals a card menu that appears only while the pointer is over that listing', async () => {
  await withFixture([fixtures.today, fixtures.old], { survey: true, hoverOnly: true }, async ({ run, actions }) => {
    assert.equal((await run()).deleted, 1);
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old','survey:old']);
  });
});


test('a fresh post-deletion survey is proof even when React retains the original card', async () => {
  await withFixture([fixtures.today, fixtures.old], { survey: true, retainCard: true }, async ({ run, events, actions }) => {
    assert.equal((await run()).deleted, 1);
    assert.equal(events[1].proof, 'survey_after_confirm');
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old','survey:old']);
  });
});


test('reads an exact listing title from a div in the confirmation dialog', async () => {
  await withFixture([fixtures.today, fixtures.old], { survey: true, titleDiv: true }, async ({ run, actions }) => {
    assert.equal((await run()).deleted, 1);
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old','survey:old']);
  });
});


test('accepts the production confirmation question when it omits the listing title', async () => {
  await withFixture([fixtures.today, fixtures.old], { survey: true, titleAbsent: true }, async ({ run, actions }) => {
    assert.equal((await run()).deleted, 1);
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old','survey:old']);
  });
});


test('confirms removal after the remaining seller cards refresh their metrics', async () => {
  await withFixture([fixtures.today, fixtures.old], { refreshList: true }, async ({ run, events, actions }) => {
    assert.equal((await run()).deleted, 1);
    assert.equal(events[1].proof, 'removed_from_refreshed_list');
    assert.deepEqual(await actions(), ['menu:old','option:old','confirm:old']);
  });
});
