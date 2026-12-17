'use strict';

// Read only after a failed composer step; never click, navigate or submit.
function probe() {
  const painted = el => {
    for (let n = el; n; n = n.parentElement) {
      const style = getComputedStyle(n);
      if (n.hidden || n.hasAttribute('inert') || n.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };
  const label = el => String(el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim().slice(0, 180);
  const locationInputs = [...document.querySelectorAll('input')]
    .filter(el => /localiza[cç][aã]o|location/i.test(el.getAttribute('aria-label') || el.getAttribute('placeholder') || '') && painted(el))
    .slice(0, 4).map(el => ({value: String(el.value || '').slice(0, 180), role: el.getAttribute('role'), controls: el.getAttribute('aria-controls'), expanded: el.getAttribute('aria-expanded'), invalid: el.getAttribute('aria-invalid')}));
  return {
    url: location.protocol === 'chrome-error:' ? 'chrome-error://chromewebdata/' : location.origin + location.pathname,
    readyState: document.readyState,
    text: String(document.body?.innerText || '').slice(-4000),
    fileInputs: document.querySelectorAll('input[type="file"]').length,
    fields: [...document.querySelectorAll('input:not([type="password"]),textarea,[role="combobox"]')].filter(painted)
      .filter(el => !/one-time-code|password/i.test(el.getAttribute('autocomplete') || ''))
      .slice(0, 30).map(el => ({
        label: String(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.closest('label')?.innerText || el.innerText || '').slice(0, 180),
        tag: el.tagName, role: el.getAttribute('role'), required: el.required === true || el.getAttribute('aria-required') === 'true',
        invalid: el.getAttribute('aria-invalid'), valueLength: String(el.value ?? el.textContent ?? '').trim().length,
        disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true'
      })),
    locationInputs,
    options: [...document.querySelectorAll('[role="option"]')].filter(painted).slice(0, 12).map(label),
    menuOptions: [...document.querySelectorAll('[role="option"],[role="radio"],[role="menuitemradio"],[role="menuitem"]')]
      .filter(painted).slice(0, 24).map(el=>({label:label(el),role:el.getAttribute('role'),disabled:el.getAttribute('aria-disabled')==='true'})),
    listboxes: [...document.querySelectorAll('[role="listbox"]')].filter(painted).slice(0, 4).map(el => ({id: el.id, text: String(el.innerText || '').slice(0, 400)})),
    controls: [...document.querySelectorAll('button,[role="button"],[role="combobox"]')].filter(painted).slice(0, 40).map(el => {
      const rect = el.getBoundingClientRect();
      return {label:label(el),role:el.getAttribute('role'),expanded:el.getAttribute('aria-expanded'),
        controls:el.getAttribute('aria-controls')||el.getAttribute('aria-owns'),
        disabled:!!el.disabled||el.getAttribute('aria-disabled')==='true',
        inViewport:rect.bottom>0&&rect.right>0&&rect.top<innerHeight&&rect.left<innerWidth};
    }),
    busy: [...document.querySelectorAll('[role="progressbar"],[aria-busy="true"]')].some(painted)
  };
}

async function read(page, {timeoutMs = 5000} = {}) {
  require('./interactionLease').assert(page);
  let timer;
  try {
    return await Promise.race([
      page.evaluate(probe),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('robe_failure_capture_timeout')), timeoutMs); })
    ]);
  } finally { clearTimeout(timer); }
}

module.exports = {probe, read};
