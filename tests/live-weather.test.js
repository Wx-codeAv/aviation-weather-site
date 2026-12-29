// The airport lookup. These tests run the real page scripts against a small fake page, a fake clock, and saved-style
// replies. Nothing here goes online.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const PAGE = read('pages/decoder.html');
const SOURCE = read('js/live-weather.js');
const ADDRESS = 'https://lookup.example.workers.dev';
const SITE = 'https://crosswindwx.com';
const MIN = 60000, HOUR = 60 * MIN;
const NOON = Date.UTC(2026, 11, 28, 12);

const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms) => { const d = new Date(ms); return pad(d.getUTCDate()) + pad(d.getUTCHours()) + pad(d.getUTCMinutes()); };

function metar(id, at, body = '22014G22KT 10SM BKN020 12/04 A2992') {
  return { status: 'ok', raw: `METAR ${id} ${stamp(at)}Z ${body}`, observed: at };
}
function taf(id, issued, body = '18010KT P6SM BKN020', hours = 24) {
  const from = Math.floor(issued / HOUR) * HOUR, to = from + hours * HOUR;
  return { status: 'ok', raw: `TAF ${id} ${stamp(issued)}Z ${stamp(from).slice(0, 4)}/${stamp(to).slice(0, 4)} ${body}`, issued, from, to };
}
const answer = (id, now, m = metar(id, now - 34 * MIN), t = taf(id, now - 2 * HOUR)) => ({ id, fetched: now, now, metar: m, taf: t });
const ok = (body) => ({ ok: true, json: async () => body });

const MINIMUMS = read('js/minimums-check.js').match(/MINIMUMS_KEY = '([^']+)'/)[1];

function makePage({ address = ADDRESS, serverNow = NOON, deviceNow = serverNow, saved = null, origin = SITE, search = '' } = {}) {
  const els = {}, listeners = {}, timers = [], scrolled = [];
  const clock = { server: serverNow, wall: deviceNow, steady: 1000 };
  const on = (target) => (type, fn) => { (listeners[`${target}:${type}`] = listeners[`${target}:${type}`] || []).push(fn); };
  const make = (id) => {
    const classes = new Set();
    return {
      id, hidden: new RegExp(`id="${id}"[^>]*\\shidden`).test(PAGE), textContent: '', innerHTML: '', value: '', className: '', title: '', style: {}, dataset: {}, tabIndex: 0,
      addEventListener: on(id), scrollIntoView() { scrolled.push(id); }, setAttribute() {}, focus() { scrolled.push('focus'); }, closest: () => make('closest'), querySelector: () => null, querySelectorAll: () => [],
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, want) => (want ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    };
  };
  const el = (id) => (els[id] = els[id] || make(id));
  const tabs = ['metar', 'taf'].map((product) => Object.assign(el(`tab-${product}`), { dataset: { product } }));
  const document = {
    visibilityState: 'visible', getElementById: el, querySelector: () => null,
    querySelectorAll: (q) => (q === '.product-tab' ? tabs : []), createElement: () => make('new'), addEventListener: on('document'),
  };
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [clock.wall])); } static now() { return clock.wall; } }
  const requests = [];
  const context = {
    console, URLSearchParams, AbortController, SyntaxError, document, location: { ...Object.fromEntries(['origin', 'protocol', 'host', 'hostname', 'port'].map((k) => [k, origin === 'null' ? '' : new URL(origin)[k]])), origin, href: `${origin}/pages/decoder.html${search}`, search, hash: '' }, Date: FakeDate, performance: { now: () => clock.steady },
    localStorage: { getItem: (key) => (saved && key === MINIMUMS ? JSON.stringify(saved) : null), setItem() {} },
    addEventListener: on('window'), setInterval: (fn, ms) => { timers.push({ fn, ms }); }, requestAnimationFrame: (f) => f(),
    setTimeout: (fn, ms) => { const t = { fn, ms, once: true }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.off = true; },
    fetch: (url, options) => {
      if (url.startsWith('../assets/data/')) return Promise.resolve(ok({ airports: { KMCI: { n: 'KANSAS CITY INTL', v: 1.1, r: [[['01L', 15], ['19R', 195]]] } } }));
      return new Promise((resolve, reject) => {
        requests.push({ url, options, resolve, reject });
        options.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    },
  };
  context.window = context;
  vm.createContext(context);
  const setAddress = (code) => code.replace(/const LIVE_WEATHER_URL = '[^']*';/, `const LIVE_WEATHER_URL = '${address}';`);
  for (const file of ['metar-decoder', 'taf-decoder', 'taf-slider', 'wind-math', 'minimums-check', 'taf-minimums', 'live-weather']) {
    const code = read(`js/${file}.js`);
    vm.runInContext(file === 'live-weather' ? setAddress(code) : code, context, { filename: file });
  }
  vm.runInContext(PAGE.match(/<script>\s*(\/\/ Product tab switching[\s\S]*?)<\/script>/)[1], context);
  const fire = (name, event = {}) => { for (const fn of listeners[name] || []) fn(event); };
  fire('document:DOMContentLoaded');
  const settle = () => new Promise((done) => setImmediate(() => setImmediate(done)));
  const shows = (id) => !el(id).hidden && !el(id).classList.contains('live-covered');
  return {
    el, fire, settle, clock, scrolled, requests, context, document, listeners, timers, shows,
    pass(ms, { asleep = false } = {}) { clock.server += ms; clock.wall += ms; if (!asleep) clock.steady += ms; },
    tick() { for (const t of timers) if (!t.once) t.fn(); },
    async look(id, reply) {
      el('live-id').value = id;
      fire('live-go:click');
      await settle();
      if (reply !== undefined) { requests[requests.length - 1].resolve(ok(reply)); await settle(); }
    },
    category: () => shows('decoder-output') || shows('taf-output'),
    note: (kind) => (el(`live-${kind}-note`).hidden ? '' : el(`live-${kind}-note`).textContent),
    line: (kind) => el(`live-${kind}-line`).textContent,
    raw: (kind) => (el(`live-${kind}-raw`).hidden ? '' : el(`live-${kind}-raw`).textContent),
    hide() { document.visibilityState = 'hidden'; fire('document:visibilitychange'); },
    show() { document.visibilityState = 'visible'; fire('document:visibilitychange'); },
  };
}

// ── Address and policy ──

test('the address and the decoder page\'s policy match, and no other page names an outside address', () => {
  const address = SOURCE.match(/const LIVE_WEATHER_URL = '([^']*)';/)[1];
  assert.match(address, /^$|^https:\/\/[a-z0-9.-]+$/);
  const allowed = PAGE.match(/connect-src ([^;"]+)/)[1];
  assert.equal(allowed, address ? `'self' ${address}` : "'self'");
  assert.equal(SOURCE.split('workers.dev').length - 1, address ? 2 : 1, 'the address is in one place');
});

test('with no address, the lookup stays hidden, does nothing, and pasting works', async () => {
  const page = makePage({ address: '' });
  assert.equal(page.el('live-lookup').hidden, true);
  assert.equal(page.listeners['live-go:click'], undefined);
  assert.equal(page.timers.length, 0);
  page.el('metar-input').value = 'METAR KDEN 281153Z 27008KT 10SM CLR 08/M05 A3010';
  page.fire('btn-decode:click');
  assert.ok(page.shows('decoder-output'));
  assert.equal(page.shows('live-status'), false);
});

// The lookup service answers only https://crosswindwx.com, so anywhere else every lookup would fail.
// There is no switch for local testing. Load the page as https://crosswindwx.com and route it to the local files instead.
for (const [where, origin, search = ''] of [
  ['the laptop conference copy', 'http://127.0.0.1:8000'],
  ['the conference copy with extras in its address', 'http://127.0.0.1:8000', '?live=1&debug=1&origin=https://crosswindwx.com'],
  ['localhost', 'http://localhost:8000'],
  ['a file opened from disk', 'null'],
  ['the site without https', 'http://crosswindwx.com'],
  ['the www address', 'https://www.crosswindwx.com'],
  ['another port', 'https://crosswindwx.com:8443'],
  ['a lookalike address', 'https://crosswindwx.com.example.com'],
]) {
  test(`the lookup stays hidden and does nothing on ${where}`, async () => {
    const page = makePage({ origin, search });
    assert.equal(page.el('live-lookup').hidden, true);
    assert.equal(page.listeners['live-go:click'], undefined);
    assert.equal(page.timers.length, 0);
    await page.look('KMCI');
    assert.equal(page.requests.length, 0);
  });
}

test('pasting works the same on the site and on the conference copy', () => {
  const results = [SITE, 'http://127.0.0.1:8000'].map((origin) => {
    const page = makePage({ origin, saved: { ceiling: 3000, visibility: 5, crosswind: 8, wind: 15, gusts: 20 } });
    page.el('metar-input').value = 'METAR KMCI 281153Z 27018G25KT 3SM BR BKN015 08/M05 A3010';
    page.fire('btn-decode:click');
    assert.ok(page.shows('decoder-output'));
    page.fire('tab-taf:click');
    page.el('taf-input').value = 'TAF KMCI 281120Z 2812/2912 18010KT P6SM BKN020 FM281800 20015KT 2SM BR OVC008';
    page.fire('btn-decode-taf:click');
    assert.ok(page.shows('taf-output'));
    const ids = ['cat-badge', 'decoder-output', 'decoder-error', 'minimums-check', 'taf-output', 'taf-error', 'taf-station', 'taf-timeline', 'taf-slider', 'taf-mins'];
    return JSON.stringify(ids.map((id) => [id, page.el(id).hidden, page.el(id).textContent, page.el(id).innerHTML]));
  });
  assert.match(results[0], /IFR/);
  assert.equal(results[1], results[0]);
});

// ── A good answer ──

test('a fresh answer shows the times, the age, and the decode', async () => {
  const page = makePage();
  assert.equal(page.el('live-lookup').hidden, false);
  await page.look(' kmci ', answer('KMCI', NOON));
  assert.equal(page.requests[0].url, `${ADDRESS}/wx?id=KMCI`);
  assert.deepEqual([page.requests[0].options.credentials, page.requests[0].options.redirect, page.requests[0].options.referrerPolicy], ['omit', 'error', 'no-referrer']);
  assert.equal(page.line('metar'), 'METAR observed D28 11:26Z, 34 minutes ago');
  assert.equal(page.line('taf'), 'TAF issued D28 10:00Z, 2 hours ago. Valid D28 10:00Z to D29 10:00Z');
  assert.equal(page.el('cat-badge').textContent, 'MVFR');
  assert.ok(page.shows('decoder-output'));
  assert.equal(page.el('live-title').textContent, 'KMCI');
  assert.equal(page.el('live-fetched').textContent, 'D28 12:00Z');
  assert.match(PAGE, /Source: aviationweather\.gov, checked <span id="live-fetched"><\/span>\. Not an official briefing\./);
  assert.match(PAGE, /The airport ID you type goes through our lookup service, which runs on Cloudflare/);
  page.pass(MIN); page.tick();
  assert.equal(page.line('metar'), 'METAR observed D28 11:26Z, 35 minutes ago');
});

test('the TAF tab shows the live TAF, starting at the server\'s hour even if the device clock is wrong', async () => {
  const page = makePage({ deviceNow: NOON - 40 * 24 * HOUR });
  await page.look('KMCI', answer('KMCI', NOON));
  page.fire('tab-taf:click');
  assert.ok(page.shows('taf-output'));
  assert.equal(page.shows('decoder-output'), false);
  assert.equal(page.el('taf-station').textContent, 'KMCI');
  assert.match(page.el('taf-slider').innerHTML, /id="taf-sl-input"[^>]*value="2"/);
  page.fire('tab-metar:click');
  assert.ok(page.shows('decoder-output'));
});

test('three letters are looked up in the airport file, and never guessed', async () => {
  const page = makePage();
  await page.look('MCI');
  assert.equal(page.requests[0].url, `${ADDRESS}/wx?id=KMCI`);
  for (const typed of ['ANC', '', 'KMCIX', '1ABC', 'K<b>']) {
    await page.look(typed);
    assert.match(page.el('live-error').textContent, /^Enter the four-letter airport ID/, typed);
  }
  assert.equal(page.requests.length, 1);
});

// ── Age ──

for (const [minutes, state, note, decoded] of [
  [74, 'ok', '', true], [75, 'amber', 'Old report. A newer one should exist.', true], [76, 'amber', 'Old report. A newer one should exist.', true],
  [119, 'amber', 'Old report. A newer one should exist.', true], [121, 'red', 'Too old to use.', false],
]) {
  test(`a METAR ${minutes} minutes old: ${note || 'no warning'}`, async () => {
    const page = makePage();
    await page.look('KMCI', answer('KMCI', NOON, metar('KMCI', NOON - minutes * MIN)));
    assert.equal(page.el('live-metar').dataset.tone, state);
    assert.equal(page.note('metar'), note);
    assert.equal(page.shows('decoder-output'), decoded);
    assert.equal(page.raw('metar').startsWith('METAR KMCI'), !decoded);
    assert.equal(page.el('minimums-check').innerHTML === '', !decoded, 'minimums run only for a usable report');
  });
}

test('the state changes by itself while the page stays open', async () => {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON));
  page.pass(41 * MIN); page.tick();
  assert.equal(page.note('metar'), 'Old report. A newer one should exist.');
  assert.match(page.el('live-say').textContent, /Old report/);
  page.pass(46 * MIN); page.tick();
  assert.equal(page.note('metar'), 'Too old to use.');
  assert.equal(page.category(), false);
});

test('ages work across midnight and a month end', async () => {
  const now = Date.UTC(2027, 0, 1, 0, 10);
  const page = makePage({ serverNow: now });
  await page.look('KMCI', answer('KMCI', now, metar('KMCI', now - 17 * MIN), taf('KMCI', now - 40 * MIN)));
  assert.equal(page.line('metar'), 'METAR observed D31 23:53Z, 17 minutes ago');
  assert.equal(page.line('taf'), 'TAF issued D31 23:30Z, 40 minutes ago. Valid D31 23:00Z to D01 23:00Z');
  assert.ok(page.shows('decoder-output'));
});

test('a TAF that ends at hour 24 is read as midnight', async () => {
  const page = makePage();
  const t = taf('KMCI', NOON - HOUR, '18010KT P6SM BKN020', 13);
  t.raw = t.raw.replace('/2900', '/2824');
  await page.look('KMCI', answer('KMCI', NOON, undefined, t));
  assert.equal(page.el('live-taf').dataset.tone, 'ok');
});

test('a wrong device clock doesn\'t change the age', async () => {
  for (const wrong of [-5 * HOUR, 5 * HOUR, 400 * 24 * HOUR]) {
    const page = makePage({ deviceNow: NOON + wrong });
    await page.look('KMCI', answer('KMCI', NOON));
    assert.match(page.line('metar'), /34 minutes ago$/);
  }
});

test('time spent waiting for the answer counts as age', async () => {
  const page = makePage();
  await page.look('KMCI');
  page.pass(10 * MIN);
  page.requests[0].resolve(ok(answer('KMCI', NOON)));
  await page.settle();
  assert.match(page.line('metar'), /44 minutes ago$/);
});

for (const [name, wake] of [
  ['the page becomes visible', (p) => p.show()],
  ['the back button', (p) => { p.document.visibilityState = 'visible'; p.fire('window:pageshow', { persisted: true }); }],
  ['a frozen tab resumes', (p) => { p.document.visibilityState = 'visible'; p.fire('document:resume'); }],
]) {
  test(`after three hours asleep, ${name}: "Too old to use" and no category at any moment`, async () => {
    const page = makePage();
    await page.look('KMCI', answer('KMCI', NOON));
    assert.ok(page.category());
    page.hide();
    assert.equal(page.category(), false, 'covered while out of sight');
    assert.equal(page.shows('live-status'), false);
    page.pass(3 * HOUR, { asleep: true });
    page.tick();
    assert.equal(page.category(), false);
    wake(page);
    assert.equal(page.note('metar'), 'Too old to use.');
    assert.ok(page.shows('live-status'));
    assert.equal(page.category(), false);
  });
}

test('focus, printing, and the next second all work the age out again', async () => {
  for (const event of ['window:focus', 'window:beforeprint', 'tick']) {
    const page = makePage();
    await page.look('KMCI', answer('KMCI', NOON));
    page.pass(3 * HOUR, { asleep: true });
    if (event === 'tick') page.tick(); else page.fire(event);
    assert.equal(page.note('metar'), 'Too old to use.', event);
    assert.equal(page.category(), false, event);
  }
  assert.ok(makePage().timers.some((t) => t.ms === 1000));
});

test('leaving the page covers live weather, and a short trip away brings it back', async () => {
  for (const away of ['window:pagehide', 'document:freeze']) {
    const page = makePage();
    await page.look('KMCI', answer('KMCI', NOON));
    page.fire(away);
    assert.equal(page.category(), false, away);
    page.pass(MIN);
    page.fire('window:pageshow');
    assert.ok(page.category(), away);
  }
});

test('a device clock turned back doesn\'t make a report newer', async () => {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON));
  page.clock.steady += 3 * HOUR; page.clock.wall -= HOUR; page.tick();
  assert.equal(page.note('metar'), 'Too old to use.');
});

// ── Times that can't be right ──

test('a report time more than 10 minutes ahead is an error with no age, category, or minimums', async () => {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON, metar('KMCI', NOON + 11 * MIN), taf('KMCI', NOON + 11 * MIN)));
  for (const kind of ['metar', 'taf']) {
    assert.match(page.line(kind), /is in the future\.$/);
    assert.doesNotMatch(page.line(kind) + page.note(kind), /ago/);
  }
  assert.equal(page.category(), false);
  page.fire('tab-taf:click');
  assert.equal(page.category(), false);
  assert.equal(page.el('minimums-check').innerHTML, '');
  await page.look('KMCI', answer('KMCI', NOON, metar('KMCI', NOON + 9 * MIN)));
  assert.match(page.line('metar'), /9 minutes ahead of the current time$/);
});

test('times that disagree give no age and no decode', async () => {
  const m = metar('KMCI', NOON - 34 * MIN), t = taf('KMCI', NOON - 2 * HOUR);
  for (const [kind, change] of [
    ['metar', { observed: m.observed + HOUR }], ['metar', { observed: null }], ['metar', { observed: m.observed - 31 * 24 * HOUR }],
    ['taf', { issued: t.issued + MIN }], ['taf', { from: t.from - HOUR }], ['taf', { to: t.to + HOUR }], ['taf', { to: null }],
  ]) {
    const page = makePage();
    await page.look('KMCI', answer('KMCI', NOON, kind === 'metar' ? { ...m, ...change } : m, kind === 'taf' ? { ...t, ...change } : t));
    if (kind === 'taf') page.fire('tab-taf:click');
    assert.match(page.line(kind), /match the times? from aviationweather\.gov\.$/);
    assert.doesNotMatch(page.line(kind) + page.note(kind), /ago/);
    assert.equal(page.category(), false);
  }
});

// ── TAF states ──

async function lookTaf(t) {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON, { status: 'none' }, t));
  page.fire('tab-taf:click');
  return page;
}

test('a TAF issued more than 8 hours ago but still valid gets an amber warning', async () => {
  const at8 = await lookTaf(taf('KMCI', NOON - 8 * HOUR));
  assert.equal(at8.note('taf'), '');
  const page = await lookTaf(taf('KMCI', NOON - 8 * HOUR - MIN));
  assert.equal(page.note('taf'), 'Old forecast. A newer one may exist.');
  assert.equal(page.el('live-taf').dataset.tone, 'amber');
  assert.ok(page.shows('taf-output'));
});

test('a TAF past its valid period shows no category, and expires while the page is open', async () => {
  const page = await lookTaf(taf('KMCI', NOON - 2 * HOUR, '18010KT P6SM BKN020', 3));
  assert.ok(page.shows('taf-output'));
  page.pass(HOUR); page.tick();
  assert.equal(page.note('taf'), 'This TAF has expired.');
  assert.equal(page.category(), false);
});

test('a TAF whose period hasn\'t started says so', async () => {
  const t = taf('KMCI', NOON - 20 * MIN);
  t.from += 2 * HOUR; t.to += 2 * HOUR;
  t.raw = `TAF KMCI ${stamp(t.issued)}Z ${stamp(t.from).slice(0, 4)}/${stamp(t.to).slice(0, 4)} 18010KT P6SM BKN020`;
  const page = await lookTaf(t);
  assert.match(page.note('taf'), /valid period hasn't started yet\. It starts at D28 13:00Z/);
});

test('a NIL or canceled TAF shows that status and no forecast', async () => {
  for (const [body, words] of [['NIL', /says NIL, which means there is no forecast/], ['CNL', /was canceled/], ['CANCELLED', /was canceled/]]) {
    const t = taf('KMCI', NOON - HOUR, body);
    if (body === 'NIL') Object.assign(t, { raw: `TAF KMCI ${stamp(t.issued)}Z NIL`, from: null, to: null });
    const page = await lookTaf(t);
    assert.match(page.line('taf'), words);
    assert.match(page.note('taf'), /doesn't mean the weather is good/);
    assert.equal(page.category(), false);
  }
  const amended = taf('KMCI', NOON - HOUR, 'CNL');
  amended.raw = amended.raw.replace('TAF ', 'TAF AMD ');
  assert.match((await lookTaf(amended)).line('taf'), /was canceled/);
});

test('a NIL METAR is not decoded', async () => {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON, metar('KMCI', NOON - 5 * MIN, 'NIL')));
  assert.match(page.line('metar'), /says NIL, which means there is no report/);
  assert.equal(page.category(), false);
});

// ── No report, and failures ──

test('no METAR says it doesn\'t mean good weather, and a METAR with no TAF still works', async () => {
  const page = makePage();
  await page.look('KXYZ', answer('KXYZ', NOON, { status: 'none' }, { status: 'none' }));
  assert.equal(`${page.line('metar')} ${page.note('metar')}`, 'No METAR found for KXYZ. This doesn\'t mean the weather is good. Check the ID, or get a briefing.');
  assert.equal(page.line('taf'), 'No TAF found for this airport.');
  assert.equal(page.category(), false);
  await page.look('KMCI', answer('KMCI', NOON, undefined, { status: 'none' }));
  assert.ok(page.shows('decoder-output'));
  page.fire('tab-taf:click');
  assert.equal(page.category(), false);
});

test('every failure says it couldn\'t load the weather and why, and leaves pasted text alone', async () => {
  const page = makePage();
  page.el('metar-input').value = 'my pasted text';
  const fail = async (finish, words) => {
    await page.look('KMCI');
    await finish(page.requests[page.requests.length - 1]);
    await page.settle();
    assert.match(page.el('live-error').textContent, /^Couldn't load the weather\. .* You can still paste a report\.$/);
    assert.match(page.el('live-error').textContent, words);
    assert.equal(page.category(), false);
    assert.equal(page.el('live-reports').hidden, true);
    assert.equal(page.el('metar-input').value, 'my pasted text');
  };
  await fail((r) => r.reject(new TypeError('Failed to fetch')), /can't be reached/);
  await fail((r) => r.resolve({ ok: false, json: async () => ({ error: 'too_many_lookups' }) }), /too many lookups/);
  await fail((r) => r.resolve({ ok: false, json: async () => ({ error: 'busy' }) }), /at its limit/);
  await fail((r) => r.resolve({ ok: false, json: async () => ({ error: '<b>odd</b>' }) }), /had a problem/);
  await fail((r) => r.resolve({ ok: true, json: async () => JSON.parse('<html>') }), /wasn't a report/);
  await fail((r) => r.resolve(ok(null)), /wasn't a report/);
  await fail((r) => r.resolve(ok(answer('KDEN', NOON))), /wasn't a report/);
  await fail((r) => r.resolve(ok({ ...answer('KMCI', NOON), now: 'soon' })), /wasn't a report/);
  await fail(() => { const t = page.timers.filter((x) => x.once && !x.off).pop(); assert.equal(t.ms, 15000); t.fn(); }, /took too long/);
});

test('one report failing doesn\'t hide the other', async () => {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON, { status: 'error', error: 'source_timeout' }));
  assert.equal(`${page.line('metar')} ${page.note('metar')}`, "Couldn't load the METAR. aviationweather.gov took too long to answer.");
  assert.equal(page.el('live-taf-show').hidden, false);
  page.fire('live-taf-show:click');
  assert.ok(page.shows('taf-output'));
});

test('text that isn\'t a report for this airport never reaches a decoder', async () => {
  const page = makePage();
  let decoded = 0;
  for (const name of ['parseMetar', 'parseTaf']) { const real = page.context[name]; page.context[name] = (raw) => { decoded++; return real(raw); }; }
  for (const raw of ['METAR KDEN 281126Z 27008KT 10SM CLR', '<html>KMCI</html>', 'KMCI 281126Z 27008KT', 'TAF KMCI 281000Z', '', null, `METAR KMCI 281126Z ${'A'.repeat(5000)}`]) {
    await page.look('KMCI', answer('KMCI', NOON, { status: 'ok', raw, observed: NOON - 34 * MIN }, { status: 'ok', raw: 'METAR KMCI 281126Z', issued: NOON }));
    assert.match(page.line('metar'), /^Couldn't load the METAR/, String(raw).slice(0, 20));
    page.fire('tab-taf:click');
    assert.match(page.line('taf'), /^Couldn't load the TAF/);
    page.fire('tab-metar:click');
  }
  assert.equal(decoded, 0);
});

// ── One result at a time ──

test('a slow answer for one airport never replaces a newer one', async () => {
  const page = makePage();
  await page.look('KMCI');
  await page.look('KDEN');
  const [slow, quick] = page.requests;
  assert.equal(slow.options.signal.aborted, true);
  quick.resolve(ok(answer('KDEN', NOON, metar('KDEN', NOON - 5 * MIN))));
  await page.settle();
  slow.resolve(ok(answer('KMCI', NOON)));
  await page.settle();
  assert.equal(page.el('live-title').textContent, 'KDEN');
  assert.match(page.line('metar'), /5 minutes ago$/);
});

test('the order still holds if the old request can\'t be stopped', async () => {
  const page = makePage();
  page.context.AbortController = class { constructor() { this.signal = { addEventListener() {} }; } abort() {} };
  await page.look('KMCI');
  await page.look('KDEN');
  page.requests[1].resolve(ok(answer('KDEN', NOON)));
  await page.settle();
  page.requests[0].resolve(ok(answer('KMCI', NOON)));
  await page.settle();
  assert.equal(page.el('live-title').textContent, 'KDEN');
});

test('starting a lookup clears the old result first', async () => {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON));
  await page.look('KDEN');
  assert.equal(page.category(), false);
  assert.equal(page.el('live-reports').hidden, true);
  assert.equal(page.el('live-error').textContent, 'Getting the latest weather for KDEN.');
});

test('pasting ends the live result, and a late answer can\'t replace pasted weather', async () => {
  const page = makePage();
  await page.look('KMCI');
  page.el('metar-input').value = 'METAR KDEN 281153Z 27008KT 10SM CLR 08/M05 A3010';
  page.fire('btn-decode:click');
  page.requests[0].resolve(ok(answer('KMCI', NOON)));
  await page.settle();
  assert.equal(page.el('cat-badge').textContent, 'VFR');
  assert.equal(page.shows('live-status'), false);
  await page.look('KMCI', answer('KMCI', NOON));
  page.fire('btn-decode:click');
  assert.equal(page.shows('live-status'), false);
  assert.ok(page.shows('decoder-output'));
  page.pass(5 * HOUR); page.tick();
  assert.ok(page.shows('decoder-output'), 'pasted text has no age, so it stays');
});

// ── The same code as pasted text ──

test('live weather and pasted weather give the same decode and the same minimums result', async () => {
  const saved = { ceiling: 3000, visibility: 5, crosswind: 8, wind: 15, gusts: 20 };
  const report = metar('KMCI', NOON - 34 * MIN), forecast = taf('KMCI', NOON - 2 * HOUR);
  const watch = (page) => {
    const seen = [];
    for (const name of ['renderDecoder', 'renderTaf', 'renderMinimumsCheck', 'tafMinimumsInit']) {
      const real = page.context[name];
      page.context[name] = (...a) => { seen.push([name, JSON.stringify(a[0])]); return real(...a); };
    }
    return seen;
  };
  const livePage = makePage({ saved }), pastePage = makePage({ saved });
  const a = watch(livePage), b = watch(pastePage);
  await livePage.look('KMCI', answer('KMCI', NOON, report, forecast));
  livePage.fire('tab-taf:click');
  pastePage.el('metar-input').value = report.raw;
  pastePage.fire('btn-decode:click');
  pastePage.fire('tab-taf:click');
  pastePage.el('taf-input').value = forecast.raw;
  pastePage.fire('btn-decode-taf:click');
  assert.deepEqual(a, b);
  assert.deepEqual(a.map((x) => x[0]), ['renderDecoder', 'renderMinimumsCheck', 'renderTaf', 'tafMinimumsInit']);
  assert.equal(livePage.el('minimums-check').innerHTML, pastePage.el('minimums-check').innerHTML);
  assert.doesNotMatch(SOURCE, /checkAgainstMinimums|checkMetarAgainstMinimums|readMinimums|flightCategory/);
});

test('fetched text is never written as HTML by the lookup', () => {
  assert.doesNotMatch(SOURCE, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
});

test('text with tags in a report is shown as text', async () => {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON, metar('KMCI', NOON - 34 * MIN, '22014KT 10SM CLR 12/04 A2992 RMK <img src=x onerror=alert(1)>')));
  for (const id of ['decoded-raw', 'decoded-fields', 'minimums-check', 'cat-scale']) assert.doesNotMatch(page.el(id).innerHTML, /<img/i, id);
});

// ── In view ──

test('every result is scrolled into view, most of all the ones with no decode', async () => {
  const page = makePage();
  const results = {
    fresh: answer('KMCI', NOON),
    'too old': answer('KMCI', NOON, metar('KMCI', NOON - 3 * HOUR)),
    none: answer('KMCI', NOON, { status: 'none' }, { status: 'none' }),
    failed: { id: 'KDEN' },
  };
  for (const [name, reply] of Object.entries(results)) {
    await page.look('KMCI');
    page.scrolled.length = 0;
    page.requests.at(-1).resolve(ok(reply));
    await page.settle();
    assert.equal(page.scrolled.at(-1), 'live-status', name);
  }
  await page.look('KMCI', answer('KMCI', NOON, undefined, { ...taf('KMCI', NOON - HOUR, 'CNL') }));
  page.scrolled.length = 0;
  page.fire('tab-taf:click');
  assert.equal(page.scrolled.at(-1), 'live-status', 'the tab of a canceled TAF');
  page.scrolled.length = 0;
  page.fire('live-metar-show:click');
  assert.equal(page.scrolled.at(-1), 'live-status', 'focus moves first, or it would stop the scroll');
  page.scrolled.length = 0;
  await page.look('??');
  assert.deepEqual(page.scrolled, ['live-status'], 'a bad ID');
  page.scrolled.length = 0;
  page.tick();
  assert.deepEqual(page.scrolled, [], 'the page never scrolls by itself while someone reads');
});

test('the headings in the TAF minimums check follow the page order', () => {
  assert.doesNotMatch(read('js/taf-minimums.js'), /<h[4-6]/);
});

test('a time up to 10 minutes ahead is decoded, and the page says it is ahead, never "ago"', async () => {
  const page = makePage();
  await page.look('KMCI', answer('KMCI', NOON, metar('KMCI', NOON + 9 * MIN), taf('KMCI', NOON + 5 * MIN)));
  assert.match(page.line('metar'), /12:09Z, 9 minutes ahead of the current time$/);
  assert.match(page.line('taf'), /12:05Z, 5 minutes ahead of the current time\. Valid/);
  assert.equal(page.category(), true);
  page.pass(10 * MIN);
  page.tick();
  assert.match(page.line('metar'), /, 1 minute ago$/);
});
