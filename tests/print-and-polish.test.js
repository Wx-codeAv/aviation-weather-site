// Nav Log print layout, crosswind diagram labels, the homepage sample, and Canadian wind shear order.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadDecoders, readRepoFile } = require('./load-site.js');

const site = loadDecoders();
const HEAD = 'TAF CZVL 281140Z 2812/2824';

test('wind shear between the wind and the visibility is read, and the group keeps its category', () => {
  const p = site.parseTaf(`${HEAD} 16010KT WS005/19030KT P6SM SCT240 FM281600 18012KT WS010/20045KT 2SM BR OVC008`);
  const [base, fm] = p.groups;
  assert.equal(base.unreadable, null);
  assert.equal(base.windShears[0].raw, 'WS005/19030KT');
  assert.equal(base.windShears[0].altitude, 500);
  assert.equal(base.visibility.raw, 'P6SM');
  assert.equal(base.flightCategory, 'VFR');
  assert.equal(fm.windShears[0].speed, 45);
  assert.equal(fm.flightCategory, 'IFR');
});

test('both wind shear orders give the same result', () => {
  const read = (body) => site.parseTaf(`${HEAD} ${body}`).groups[0];
  const canada = read('16010KT WS005/19030KT 4SM BR BKN020'), us = read('16010KT 4SM BR BKN020 WS005/19030KT');
  assert.deepEqual(JSON.stringify(canada), JSON.stringify(us));
  assert.equal(us.flightCategory, 'MVFR');
});

test('junk around an early wind shear group still removes the category', () => {
  for (const body of ['16010KT WS005/19030K P6SM SCT240', '16010KT WS005/19030KT P6XSM SCT240', '16010KT XX WS005/19030KT P6SM SCT240', '16010KT WS005/19030KT SCT240']) {
    assert.equal(site.parseTaf(`${HEAD} ${body}`).groups[0].flightCategory, null, body);
  }
});

test('the Nav Log prints the summary, then the table, then the filled-in boxes, and hides the rest', () => {
  const page = readRepoFile('pages/navlog.html');
  const at = (s) => { const i = page.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at('id="nl-print-header"') < at('id="pr-status"'));
  assert.ok(at('id="pr-status"') < at('id="nl-table"'));
  assert.ok(at('id="nl-table"') < at('id="nl-print-extra"'));
  assert.match(page, /main > \.container > :not\(\.nl-print-header\):not\(\.nl-table-section\):not\(\.nl-print-extra\)/);
  assert.match(page, /@media screen \{ \.nl-print-header, \.nl-print-extra \{ display: none; \} \}/);
  assert.match(page, /html, body \{ background: #fff !important; \}/);
  assert.doesNotMatch(page, /break-before: page/);
  assert.match(page, /<strong>NAV LOG INCOMPLETE\.<\/strong> No reserve verdict/);
});

test('the homepage sample says tap as well as hover', () => {
  assert.match(readRepoFile('index.html'), /hover or tap any code to decode it/);
});

test('the Personal Minimums title uses the display font, like the other tool pages', () => {
  const rule = (file, sel) => readRepoFile(file).match(new RegExp(`\\.${sel} h1 \\{([^}]*)\\}`))[1].replace(/\s+/g, ' ');
  assert.equal(rule('pages/minimums.html', 'minimums-hero'), rule('pages/crosswind.html', 'cw-hero'));
});

test('no label on the crosswind diagram covers another label, a runway number, or a compass letter', () => {
  const page = readRepoFile('pages/crosswind.html');
  const cut = (from, to) => { const a = page.indexOf(from), b = page.indexOf(to, a); assert.ok(a > 0 && b > a, from); return page.slice(a, b); };
  const svg = {};
  const box = vm.createContext({ document: { getElementById: () => svg } });
  vm.runInContext(`const C=[180,170], MIN_DRAW=0.3, INK='', RUST='rust', SKY='', SUN='', SAGE='', SKY_TEXT='', SUN_TEXT='';
    ${cut('function pad(n)', 'function parseRwy')}${cut('function bvec', 'function drawRunway')}${cut('// ── Arrow labels', '// ── Result card helpers')}`, box);
  let checked = 0;
  for (const rwyHdg of [10, 40, 90, 130, 180, 220, 270, 330, 360]) for (let ad = -180; ad < 180; ad += 5) for (const [speed, gusts] of [[3, 0], [12, 0], [12, 25], [100, 0]]) {
    const r = ad * Math.PI / 180, hw = speed * Math.cos(r), cw = -speed * Math.sin(r);
    box.r = { hw, cw, hwAbs: Math.abs(hw), cwAbs: Math.abs(cw), gHw: gusts ? gusts * Math.cos(r) : null, gCw: gusts ? -gusts * Math.sin(r) : null, rwyNum: Math.round(rwyHdg / 10) || 36, rwyHdg, ad, side: Math.abs(cw) < 0.1 ? 'DIRECT' : cw > 0 ? 'RIGHT' : 'LEFT' };
    vm.runInContext(`drawSVG(r, ${speed}, ${gusts})`, box);
    const boxes = [...svg.innerHTML.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"([^>]*)>([^<]+)<\/text>/g)].map(([, x, y, attrs, text]) => {
      const size = +(attrs.match(/font-size="(\d+)"/) || [0, 11])[1], anton = /Anton/.test(attrs);
      const middle = /dominant-baseline/.test(attrs) ? +y : +y - 4;
      const w = text.length * size * (anton ? 0.5 : 0.6), h = size * (anton ? 1 : 0.8);
      return { text, l: +x - w / 2, r: +x + w / 2, t: middle - h / 2, b: middle + h / 2 };
    });
    boxes.forEach((p, i) => {
      assert.ok(p.l >= 0 && p.r <= 360 && p.t >= 0 && p.b <= 340, `${p.text} leaves the diagram`);
      for (const q of boxes.slice(i + 1)) assert.ok(p.l >= q.r || q.l >= p.r || p.t >= q.b || q.t >= p.b, `runway ${rwyHdg}, angle ${ad}, ${speed}G${gusts}: "${p.text}" over "${q.text}"`);
    });
    checked++;
  }
  assert.equal(checked, 9 * 72 * 4);
});
