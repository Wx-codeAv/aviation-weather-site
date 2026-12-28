// Wind shear groups, printed Nav Log warnings, typed zero elevations, Tango wind wording, stratiform icing.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadDecoders, readRepoFile } = require('./load-site.js');
const { openNavlog, leg, goodLeg, log } = require('./support/navlog-page.js');

const site = loadDecoders();
const lesson = (name) => readRepoFile(`pages/learn/${name}.html`).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
const raws = (g) => [...g.windShears].map((w) => w.raw);
const card = (raw, i = 0) => { site.g = site.parseTaf(raw).groups[i]; return vm.runInContext('buildGroupCard(g)', site); };

/* ── Wind shear ── */

const CYEG = 'TAF CYEG 281140Z 2812/2912 16010KT WS005/19030KT WS015/20045KT P6SM FEW030';

test('every wind shear group is kept and shown, before the visibility and at the end', () => {
  for (const raw of [CYEG, 'TAF CYEG 281140Z 2812/2912 16010KT P6SM FEW030 WS005/19030KT WS015/20045KT', 'TAF CYEG 281140Z 2812/2912 16010KT WS005/19030KT P6SM FEW030 WS015/20045KT']) {
    const g = site.parseTaf(raw).groups[0];
    assert.deepEqual(raws(g), ['WS005/19030KT', 'WS015/20045KT'], raw);
    assert.equal(g.flightCategory, 'VFR', raw);
    assert.match(card(raw), /WS 500 ft: 190° \/ 30 KT/);
    assert.match(card(raw), /WS 1,500 ft: 200° \/ 45 KT/);
  }
});

test('the hour-by-hour view shows every wind shear group, and a change group keeps or replaces the set', () => {
  const p = site.parseTaf(`${CYEG} TEMPO 2814/2816 3SM BR BECMG 2818/2820 WS020/22050KT`);
  const at = (h) => site.tafStateAtHours(p, site.tafTimeBase(p), h);
  assert.deepEqual(raws(at(0).prevailing), ['WS005/19030KT', 'WS015/20045KT']);
  assert.deepEqual(raws(at(2).overlays[0].state), ['WS005/19030KT', 'WS015/20045KT']);
  assert.equal(p.groups[1].carriedOver, '16010KT FEW030 WS005/19030KT WS015/20045KT');
  assert.doesNotMatch(p.groups[2].carriedOver, /WS/);
  assert.deepEqual(raws(at(12).prevailing), ['WS020/22050KT']);
  assert.match(readRepoFile('js/taf-slider.js'), /\.\.\.state\.windShears\.map/);
});

test('an FM group with no wind shear carries none over', () => {
  assert.deepEqual(raws(site.parseTaf(`${CYEG} FM281800 18010KT P6SM SKC`).groups[1]), []);
});

test('a wind shear group that cannot be read is shown as unreadable, not dropped', () => {
  const raw = 'TAF CYEG 281140Z 2812/2912 16010KT P6SM FEW030 WS005/19030KT WS015/2045KT';
  assert.match(card(raw), /WS 500 ft/);
  assert.match(card(raw), /Wind shear couldn(&#39;|')t be read \(WS015\/2045KT\)/);
  assert.equal(site.parseTaf(raw).groups[0].flightCategory, 'VFR');
});

test('nothing on the site still reads the old single wind shear field', () => {
  for (const f of ['js/taf-decoder.js', 'js/taf-slider.js', 'js/minimums-check.js', 'pages/decoder.html', 'pages/minimums.html']) assert.doesNotMatch(readRepoFile(f), /windShear\b/, f);
});

/* ── Printed warnings ── */

const printed = (p) => p.shown('pr-status');
const open = (legs, meta) => openNavlog({ saved: log(legs, meta) });

test('the altitude warning prints: true course 90, variation 0, 6,500 ft', () => {
  const p = open([goodLeg({ alt: 6500 })]);
  assert.match(p.shown('nl-banners'), /eastbound/);
  assert.match(printed(p), /ALTITUDE\. 14 CFR §91\.159.*Eastbound \(0° to 179°\) needs odd thousands \+ 500 ft: .*KDAB.*, course 90°, 6,500 ft/);
  assert.equal(printed(open([goodLeg({ alt: 5500 })])), '');
});

test('several legs share one altitude line that names each of them', () => {
  const text = printed(open([goodLeg({ fix: 'AAA', alt: 6500 }), goodLeg({ fix: 'BBB', alt: 8500 }), goodLeg({ fix: 'CCC', tc: 270, alt: 5500 })]));
  assert.equal(text.match(/ALTITUDE\./g).length, 1);
  assert.match(text, /Eastbound[^.]*AAA[^.]*BBB[^.]*\. Westbound[^.]*even thousands[^.]*CCC/);
});

test('each other banner prints too', () => {
  assert.match(printed(open([goodLeg({ alt: 5500, varDeg: '' })])), /ALTITUDE NOT CHECKED|INCOMPLETE/);
  assert.match(printed(open([goodLeg({ wd: 180, ws: 60, tas: 100 })])), /Wind correction angle over 20°: .*KDAB/);
  assert.match(printed(open([goodLeg({ tc: '' })])), /NAV LOG INCOMPLETE/);
  assert.match(printed(open([goodLeg()], { fuelOb: 6 })), /FUEL BELOW 30-MIN RESERVE/);
  assert.match(printed(open([goodLeg({ dist: 600 })], { fuelOb: 6 })), /FUEL EXHAUSTED EN ROUTE/);
  assert.match(printed(open([goodLeg()], { fuelOb: '' })), /No verdict: enter fuel on board/);
  assert.match(printed(open([goodLeg()], { etdUtc: '2pm' })), /ETD NOT READABLE/);
  assert.match(printed(openNavlog({ saved: '{bad' })), /SAVED NAV LOG NOT LOADED/);
});

test('warnings inside the panels print, and plain results and hints do not', () => {
  const p = open([goodLeg()], { fuelOb: 12, divDist: 500, divGs: 100 });
  assert.match(printed(p), /DIVERSION\. Diversion burn exceeds fuel remaining/);
  assert.doesNotMatch(printed(p), /ETE = Dist/);
  p.paste('nonsense');
  p.run('renderPrintWarnings()');
  assert.match(printed(p), /WINDS ALOFT\. Could not detect the winds format, so no winds were read\.(?!.*Two formats)/);
  p.el('nl-cruise-callout').className = 'nl-poh-callout warn';
  p.el('nl-cruise-callout').textContent = '⚠ Outside POH data range <b>';
  p.run('renderPrintWarnings()');
  assert.match(printed(p), /CRUISE PERFORMANCE\. Outside POH data range <b>/);
  assert.doesNotMatch(p.el('pr-status').innerHTML, /<b>/);
  assert.match(readRepoFile('pages/navlog.html'), /'beforeprint', \(\) => \{\s*renderPrintWarnings\(\);/);
});

test('every warning panel on the page is in the print list', () => {
  const page = readRepoFile('pages/navlog.html');
  const list = page.match(/const WARNING_PANELS = \[([\s\S]*?)\n\];/)[1];
  const ids = new Set([...page.matchAll(/<div class="nl-poh-callout"[^>]*id="([\w-]+)"/g)].map((m) => m[1]));
  assert.ok(ids.size >= 6);
  for (const id of ids) assert.ok(list.includes(`'${id}'`), id);
});

test('typed names are escaped in the printed warnings', () => {
  const p = open([goodLeg({ fix: '<img src=x>', alt: 6500 }), leg({ fix: '<i>x</i>', tc: 5 })]);
  assert.doesNotMatch(p.el('pr-status').innerHTML, /<img|<i>/);
});

/* ── Elevation of 0 ── */

test('a field elevation of 0 is remembered as typed only when the pilot types it', () => {
  const p = open([goodLeg()]);
  assert.deepEqual(p.state().entered, []);
  p.typeMeta('depElev', '0');
  assert.deepEqual(p.state().entered, ['depElev']);
  assert.deepEqual(openNavlog({ saved: p.state() }).state().entered, ['depElev'], 'kept after a reload');
  p.typeMeta('depElev', '');
  assert.deepEqual(p.state().entered, []);
  assert.match(readRepoFile('pages/navlog.html'), /Number\(value\) === 0 && !state\.entered\.includes/);
});

test('the typed list in a file is checked', () => {
  const p = openNavlog({ saved: { ...log([goodLeg()]), entered: ['destElev', 'fuelOb', '__proto__', 5, 'destElev'] } });
  assert.deepEqual(p.state().entered, ['destElev']);
  p.importFile({ ...log([goodLeg()]), entered: 'depElev' });
  assert.equal(p.alerts.length, 1);
});

/* ── Content ── */

test('Tango surface wind is "greater than 30" as in the AIM and NWSI 10-811, and explained once', () => {
  assert.match(lesson('airmets-sigmets'), /"greater than 30 knots" for sustained surface wind \(AIM 7-1-6; NWSI 10-811, §7\.1\)/);
  for (const name of ['turbulence', 'wind-shear-mountain-wave', 'weather-product-ladder']) {
    assert.match(lesson(name), /sustained surface winds greater than 30 kt/, name);
    assert.doesNotMatch(lesson(name), /30 (kt|knots) or (greater|more)|≥ ?30 kt/, name);
  }
});

test('the icing page gives stratiform cloud small droplets, and still treats it as a red flag', () => {
  const t = lesson('icing');
  assert.doesNotMatch(t, /Stratiform cloud[^.]{0,60}large supercooled droplets/i);
  assert.match(t, /Stratiform cloud below 0°C usually holds small supercooled droplets/);
  assert.match(t, /The main hazard lies in the great horizontal extent of stratiform clouds layers/);
  assert.match(t, /some stratiform clouds can contain high amounts of liquid water/);
});
