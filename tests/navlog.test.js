// The Nav Log, run through the page's own script. Each group is one item from the December 2026 audit.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openNavlog, leg, goodLeg, log, read, KEY } = require('./support/navlog-page');

const FB = read('tests/fixtures/fb-low-2026-11-03.txt');       // the last US bulletin the NWS issued
const FB_HAWAII = read('tests/fixtures/fb-hawaii-2026-11-03.txt');
const open = (legs, meta) => openNavlog({ saved: log(legs, meta) });

/* ── Text is shown as typed, and files are checked ── */

const TYPED = 'A&B <i>"x"</i> \'y\'';
const RAW = /<i>"x"|"x"<\/i>/;
const LEG_TEXT = ['fix', 'navFreq', 'navId', 'ata'];
const LEG_NUMBERS = ['alt', 'tc', 'wd', 'ws', 'tas', 'varDeg', 'dev', 'dist', 'gph', 'ate'];
const META_NUMBERS = ['fuelOb', 'reserveMin', 'defaultTas', 'defaultGph', 'defaultVar', 'climbFpm', 'descentFpm', 'cruiseAlt', 'depElev', 'destElev', 'depTpa', 'arrTpa', 'divHdg', 'divDist', 'divGs'];

for (const field of LEG_TEXT) {
  test(`leg text is shown as typed, in the table, banners, and show-work panel: ${field}`, () => {
    const p = open([goodLeg({ [field]: TYPED, tc: 175, wd: 265, ws: 60, alt: 6500 }), goodLeg({ [field]: TYPED, tc: '' })]);
    p.button(0, 'work');
    assert.equal(p.state().legs[0][field], TYPED);
    assert.doesNotMatch(p.html(), RAW);
  });
}

test('leg text is shown as typed in the climb, taxi, and descent show-work panels', () => {
  const p = open([
    leg({ fix: TYPED, _pohRow: true, _pohFuel: 1.4 }),
    leg({ fix: TYPED, _pohRow: true, _pohFuel: 1.5, _pohTime: 6, dist: 8, tas: 74 }),
    leg({ fix: TYPED, _pohRow: true, _descentRow: true, _pohFuel: 0.6, _pohTime: 9, dist: 16 }),
  ]);
  for (const i of [0, 1, 2]) p.button(i, 'work');
  assert.doesNotMatch(p.html(), RAW);
});

test('profile text is shown as typed, for every field', () => {
  const fields = Object.keys(openNavlog().state().meta).filter((k) => !META_NUMBERS.includes(k));
  assert.ok(fields.length > 30, String(fields.length));
  const p = open([goodLeg()], Object.fromEntries(fields.map((f) => [f, TYPED])));
  assert.equal(p.state().meta.notes, TYPED);
  assert.doesNotMatch(p.html(), RAW);
});

test('pasted winds text is shown as typed, in results, previews, and error messages', () => {
  const p = open([goodLeg({ fix: 'KDAB', alt: 6000 }), goodLeg({ fix: TYPED, alt: 6000 })]);
  p.paste(`no format ${TYPED}`);
  assert.doesNotMatch(p.html(), RAW);
  p.paste(`FT  3000    6000 ${TYPED}\nnothing here`);
  assert.doesNotMatch(p.html(), RAW);
  p.paste(`${TYPED} 270 kts\n90 10kts`);
  assert.doesNotMatch(p.html(), RAW);
  p.paste(`VALID ${TYPED}\nFT  3000    6000\nDAB 1808 1910+12`);
  p.apply();
  p.button(0, 'work');
  assert.equal(p.state().legs[0].wd, 190);
  assert.doesNotMatch(p.html(), RAW);
});

test('an internal error message is shown as text', () => {
  const p = open([goodLeg()]);
  p.run(`waParseInline = () => { throw new Error(${JSON.stringify(TYPED)}); }`);
  p.paste('KDAB 276° 18kts');
  assert.match(p.shown('nl-wa-callout'), /A&B/);
  assert.doesNotMatch(p.html(), RAW);
});

test('a good file loads, with new row ids and unknown keys dropped', () => {
  const p = open([goodLeg({ fix: 'OLD' })]);
  p.importFile({ ...log([goodLeg({ id: 'from-file', fix: 'NEW', extra: 1 })], { tailNum: 'N1', extra: 2 }), extra: 3 });
  const s = p.state();
  assert.equal(s.legs[0].fix, 'NEW');
  assert.equal(s.meta.tailNum, 'N1');
  assert.notEqual(s.legs[0].id, 'from-file');
  assert.doesNotMatch(JSON.stringify(s), /extra|from-file/);
});

const badFiles = {
  'not JSON': '{"legs": [',
  'null': 'null',
  'legs is an object': { meta: {}, legs: {} },
  'legs is text': { meta: {}, legs: 'abc' },
  'no legs': { meta: {} },
  'a leg is null': log([null]),
  'a leg is text': log(['abc']),
  'a leg is a list': log([[]]),
  'meta is a list': { ...log([]), meta: [] },
  'a number too big to hold': JSON.stringify(log([goodLeg()])).replace('"dist":60', '"dist":1e999'),
  'a reserve that is not 30 or 45': log([goodLeg()], { reserveMin: 5 }),
  'a negative POH fuel': log([leg({ _pohRow: true, _pohFuel: -20 })]),
  'text for a POH time': log([leg({ _pohRow: true, _pohFuel: 1, _pohTime: TYPED })]),
  'text in the winds source': log([goodLeg({ _windInterp: { station: 'DAB', valid: '', kind: 'exact', alt: TYPED, level: 3000, result: { dir: 90, spd: 5 } } })]),
};
for (const f of LEG_NUMBERS) badFiles[`text in leg ${f}`] = log([goodLeg({ [f]: TYPED })]);
for (const f of LEG_TEXT) badFiles[`an object in leg ${f}`] = log([goodLeg({ [f]: { a: 1 } })]);
for (const f of META_NUMBERS) badFiles[`text in profile ${f}`] = log([goodLeg()], { [f]: TYPED });
badFiles['a number in profile text'] = log([goodLeg()], { notes: 5 });

for (const [name, data] of Object.entries(badFiles)) {
  test(`a bad file leaves the current nav log untouched: ${name}`, () => {
    const p = open([goodLeg({ fix: 'KEEP' })], { tailNum: 'N42' });
    const [before, stored] = [p.state(), p.store[KEY]];
    p.importFile(data);
    assert.deepEqual(p.state(), before);
    assert.equal(p.store[KEY], stored);
    assert.equal(p.alerts.length, 1);
  });
}

test('the message for a bad file says the current nav log is unchanged', () => {
  for (const data of Object.values(badFiles)) {
    const p = open([goodLeg({ fix: 'KEEP' })]);
    p.importFile(data);
    assert.match(p.alerts[0], /current nav log (is|was) (unchanged|not changed)/i);
  }
});

test('saved data that fails the check is not used, is kept, and the page says so', () => {
  const bad = JSON.stringify(log([goodLeg({ dist: TYPED })]));
  const p = openNavlog({ saved: bad });
  assert.equal(p.state().legs.length, 3);
  assert.match(p.shown('nl-banners'), /saved nav log could not be read/i);
  p.typeLeg(0, 'fix', 'KDAB');
  assert.ok(Object.values(p.store).includes(bad), 'the unreadable copy is still stored');
});

/* ── Incomplete legs ── */

function assertNoVerdict(p, legName, missing) {
  for (const id of ['fs-dest-sub', 'fs-rem-time-sub']) assert.doesNotMatch(p.shown(id), /✓|above|below/i, id);
  assert.doesNotMatch(p.html(), /✓/);
  const banner = p.shown('nl-banners');
  assert.ok(banner.includes(legName), `${legName} in: ${banner}`);
  assert.match(banner, missing);
  assert.match(p.shown('tot-label'), /incomplete/i);
  assert.match(p.shown('pr-status'), /incomplete/i);
  for (const id of ['fs-min', 'fs-dest', 'fs-rem-time', 'fs-fob-time']) assert.match(p.shown(id), /^—/, id);
}

test('a complete nav log gets a verdict', () => {
  const p = open([goodLeg(), goodLeg({ fix: 'KOMN' })]);
  assert.match(p.shown('fs-dest-sub'), /Above reserve ✓/);
  assert.equal(p.shown('fs-dest'), '30.0 gal');
  assert.doesNotMatch(p.shown('tot-label'), /incomplete/i);
});

for (const [field, words] of [['tc', /true course/i], ['tas', /TAS/], ['dist', /distance/i], ['gph', /fuel flow/i]]) {
  for (const value of ['', 0, -5]) {
    if (field === 'tc' && value !== '') continue;
    test(`a leg with ${field} = "${value}" gets no verdict and is named`, () => {
      assertNoVerdict(open([goodLeg(), goodLeg({ fix: 'KOMN', [field]: value })]), 'Leg 2 (KOMN)', words);
    });
  }
}

test('a leg the pilot has barely started counts, for every field they can type in', () => {
  for (const [f, v] of [['fix', 'KOMN'], ['tc', 90], ['dist', 10], ['alt', 3500], ['wd', 80], ['ws', 9], ['navId', 'ORL'], ['navFreq', '113'], ['ate', 5], ['ata', '14:00'], ['tas', 99], ['gph', 7], ['varDeg', 2], ['dev', 1]]) {
    const p = openNavlog();
    p.importFile(log([goodLeg()]));
    p.button(0, 'add');
    for (const c of ['alt', 'wd', 'ws']) p.typeLeg(1, c, '');
    assert.match(p.shown('fs-dest-sub'), /✓/, `${f}: a blank row is ignored`);
    p.typeLeg(1, f, v);
    assert.doesNotMatch(p.shown('fs-dest-sub'), /✓/, f);
  }
});

test('untouched rows are ignored, including a new row that copied the row above', () => {
  const p = openNavlog();
  assert.doesNotMatch(p.shown('tot-label'), /incomplete/i);
  p.importFile(log([goodLeg({ alt: 3500 })]));
  p.button(0, 'add');
  assert.match(p.shown('fs-dest-sub'), /✓/);
});

test('values after an incomplete leg are not shown as if they were known', () => {
  const p = open([goodLeg(), goodLeg({ dist: '' }), goodLeg()]);
  assert.equal(p.legCell(0, 'rem'), '35.0');
  for (const cell of ['rem', 'remtime', 'eta', 'distrem']) assert.equal(p.legCell(2, cell), '—', cell);
});

test('a wind that makes the course impossible to hold is incomplete', () => {
  assertNoVerdict(open([goodLeg({ wd: 180, ws: 130 })]), 'Leg 1 (KDAB)', /wind/i);
});

test('a ground speed of zero or less is incomplete', () => {
  for (const ws of [140, 120]) assertNoVerdict(open([goodLeg({ wd: 90, ws })]), 'Leg 1 (KDAB)', /ground speed/i);
});

test('no verdict without fuel on board or a default fuel flow, and the hidden old value is not used', () => {
  for (const f of ['fuelOb', 'defaultGph']) {
    const p = open([goodLeg()]);
    p.typeMeta(f, '');
    assert.doesNotMatch(p.html(), /✓/, f);
    assert.match(p.shown('fs-dest-sub'), f === 'fuelOb' ? /fuel on board/i : /GPH/, f);
  }
});

/* ── Wind speed with no direction ── */

test('wind speed with no direction is not calm', () => {
  const p = open([goodLeg({ wd: '', ws: 25 })]);
  assertNoVerdict(p, 'Leg 1 (KDAB)', /wind direction/i);
  assert.equal(p.legCell(0, 'gs'), '—');
  assert.equal(p.legCell(0, 'mh'), '—');
});

test('wind direction with no speed is not calm, and a zero wind speed needs no direction', () => {
  assertNoVerdict(open([goodLeg({ wd: 90, ws: '' })]), 'Leg 1 (KDAB)', /wind speed/i);
  assert.match(open([goodLeg({ wd: '', ws: 0 })]).shown('fs-dest-sub'), /✓/);
});

/* ── 14 CFR 91.159 ── */

const altitudeBanner = (over) => (open([goodLeg({ wd: '', ws: 0, ...over })]).shown('nl-banners').match(/Altitude:.*/) || [''])[0];

test('the altitude check uses magnetic course, not heading', () => {
  const crab = { tc: 175, varDeg: 0, wd: 265, ws: 30, tas: 110 };
  assert.equal(altitudeBanner({ ...crab, alt: 5500 }), '');
  const warned = altitudeBanner({ ...crab, alt: 6500 });
  assert.match(warned, /magnetic course 175°/i);
  assert.doesNotMatch(warned, /MH|heading/i);
  assert.match(warned, /5,500|7,500/);
});

test('the altitude check adds west variation and subtracts east', () => {
  assert.equal(altitudeBanner({ tc: 175, varDeg: 6, alt: 6500 }), '');
  assert.notEqual(altitudeBanner({ tc: 175, varDeg: 6, alt: 5500 }), '');
  assert.equal(altitudeBanner({ tc: 183, varDeg: -6, alt: 5500 }), '');
  assert.equal(altitudeBanner({ tc: 358, varDeg: 6, alt: 5500 }), '');
});

test('every suggested altitude is legal for the course', () => {
  let seen = 0;
  const illegal = [];
  const misjudged = [];
  const missing = [];
  for (const tc of [0, 90, 179, 180, 270, 359]) {
    for (let alt = 3000; alt <= 20000; alt += 250) {
      const legal = alt % 1000 === 500 && alt < 18000 && (Math.floor(alt / 1000) % 2 === 1) === (tc < 180);
      const banner = altitudeBanner({ tc, varDeg: 0, alt });
      if ((banner === '') !== legal) misjudged.push(`${tc}° at ${alt}: ${banner}`);
      if (legal) continue;
      const suggested = [...banner.matchAll(/(?:such as|e\.g\.|or) ([\d,]+) ft/g)].map((m) => Number(m[1].replace(/,/g, '')));
      if (!suggested.length) missing.push(`${tc}° at ${alt}: ${banner}`);
      for (const s of suggested) {
        seen++;
        if (!(s % 1000 === 500 && s < 18000 && s > 3000 && (Math.floor(s / 1000) % 2 === 1) === (tc < 180))) illegal.push(`${tc}° at ${alt} suggests ${s}`);
      }
    }
  }
  assert.deepEqual(illegal, []);
  assert.deepEqual(misjudged, []);
  assert.deepEqual(missing, []);
  assert.ok(seen > 200);
});

/* ── Rounding ── */

const number = (text) => Number(text.replace(/,/g, '').match(/-?[\d.]+/)[0]);
const minutes = (text) => { const m = text.match(/(\d+):(\d\d)/); return m ? m[1] * 60 + +m[2] : number(text); };

test('trip fuel of 17.9 shows as 18', () => {
  const p = open([goodLeg({ dist: 120, gph: 17.9 })]);
  assert.equal(p.shown('fs-trip'), '18 gal');
  assert.match(p.shown('fs-trip-sub'), /rounded up/i);
});

test('fuel and time needed never round down, and fuel and time left never round up', () => {
  for (let i = 0; i < 300; i++) {
    const gph = 5 + (i * 0.37) % 9;
    const defaultGph = 6 + (i * 0.53) % 7;
    const p = open([goodLeg({ dist: 11 + i / 7, gph, tas: 97 + (i % 30) }), goodLeg({ dist: 31 + i / 9, gph })],
      { defaultGph, fuelOb: 20 + (i * 0.31) % 25, reserveMin: i % 2 ? 30 : 45, divDist: 20 + i / 11, divGs: 95 });
    const c = p.run('computeAll(state)');
    const e = 1e-6;
    const need = (id, exact) => assert.ok(number(p.shown(id)) >= exact - e, `${id} ${p.shown(id)} < ${exact}`);
    const left = (id, exact) => assert.ok(number(p.shown(id)) <= exact + e, `${id} ${p.shown(id)} > ${exact}`);
    for (const id of ['fs-trip', 'tot-fuel', 'pr-fuel']) need(id, c.totFuel);
    need('fs-reserve', c.reserveGal);
    need('fs-min', c.totFuel + c.reserveGal);
    for (const id of ['fs-dest', 'tot-rem']) left(id, c.fuelRemFinal);
    const leftMin = Math.max(0, c.fuelRemFinal / defaultGph * 60);
    if (c.fuelRemFinal >= 0) {
      assert.ok(minutes(p.shown('fs-rem-time')) <= leftMin + e, `${p.shown('fs-rem-time')} > ${leftMin}`);
      assert.ok(minutes(p.shown('fs-fob-time')) <= c.totEte + leftMin + e);
    }
    assert.ok(minutes(p.shown('fs-trip-time')) >= c.totEte - e);
    c.legs.forEach((r, n) => {
      assert.ok(number(p.legCell(n, 'fuel')) >= r.legFuel - e);
      assert.ok(number(p.legCell(n, 'rem')) <= r.fuelRem + e);
      assert.ok(minutes(p.legCell(n, 'ete')) >= r.eteRaw - e);
      if (r.remTimeMin >= 0) assert.ok(minutes(p.legCell(n, 'remtime')) <= r.remTimeMin + e);
    });
    const div = p.shown('nl-div-callout');
    assert.ok(number(div.match(/Burn [\d.]+/)[0]) >= Math.ceil((20 + i / 11) / 95 * 60 - e) / 60 * defaultGph - e, div);
    assert.ok(number(div.match(/last leg\): -?[\d.]+/)[0].replace(/.*:/, '')) <= c.fuelRemFinal + e, div);
  }
});

test('POH cruise fuel flow rounds up', () => {
  const p = open([goodLeg()]); // 8.32 + (7.875 - 8.32) x 0.25 = 8.20875
  for (const [id, v] of [['pa', 4500], ['oat', 16], ['rpm', 2400]]) p.el(`poh-cruise-${id}`).value = String(v);
  p.run('pohUpdateCruise()');
  const shown = number(p.shown('nl-cruise-callout').match(/GPH [\d.]+/)[0]);
  assert.ok(shown >= 8.20875, `${shown} < 8.20875`);
  assert.equal(p.state().legs[0].gph, shown);
});

test('POH climb time and fuel round up', () => {
  const page = openNavlog();
  const ctx = page.context;
  const poh = page.run('C172S_POH');
  const rows = poh.climb.rows;
  const at = (pa, f) => { const i = Math.max(0, rows.findIndex((r) => r.pa_ft >= pa) - 1); const [a, b] = [rows[i], rows[i + 1]]; return a[f] + (b[f] - a[f]) * (pa - a.pa_ft) / (b.pa_ft - a.pa_ft); };
  for (let from = 0; from <= 2000; from += 130) {
    for (let to = 2500; to <= 9500; to += 410) {
      const seg = ctx.window.pohInterp.climbSegment(poh, from, to, -40, -40); // colder than standard: no correction
      assert.ok(seg.time_min >= at(to, 'time_min') - at(from, 'time_min') - 1e-6, `time ${from} to ${to}`);
      assert.ok(seg.climb_fuel_gal >= at(to, 'fuel_gal') - at(from, 'fuel_gal') - 1e-6, `fuel ${from} to ${to}`);
    }
  }
});

/* ── Winds aloft ── */

const HEADER = 'FT  3000    6000    9000   12000   18000   24000  30000  34000  39000';
function windFor(text, fix, alt) {
  const p = open([goodLeg({ fix, alt, wd: 111, ws: 11 })]);
  p.paste(text);
  p.apply();
  const l = p.state().legs[0];
  return { wind: l.wd === 111 && l.ws === 11 ? null : [l.wd, l.ws], shown: p.shown('nl-wa-callout') + ' ' + p.shown('nl-wa-preview'), page: p };
}

test('real bulletin: groups land on the level they are printed under', () => {
  assert.deepEqual(windFor(FB, 'ATL', 3000).wind, [120, 28]);
  assert.deepEqual(windFor(FB, 'ATL', 6000).wind, [160, 26]);
  assert.deepEqual(windFor(FB, 'ALS', 12000).wind, [10, 20]);   // starts at 12,000
  assert.deepEqual(windFor(FB, 'ABQ', 9000).wind, [360, 19]);   // starts at 9,000
  assert.deepEqual(windFor(FB, 'ABI', 6000).wind, [330, 42]);
  assert.deepEqual(windFor(FB, 'ABQ', 34000).wind, [310, 102]); // 8102 is 310 at 102
  assert.deepEqual(windFor(FB, 'ATL', 18000).wind, [0, 0]);     // 9900 is light and variable
  assert.deepEqual(windFor(FB_HAWAII, 'LNY', 2000).wind, [70, 25]);
});

test('only direction codes 01 to 36, 51 to 86, and 9900 are read', () => {
  const row = (g) => `${HEADER}\nXYZ 1808 ${g} 2012+01 2015-05 2020-15 2025-25 203035 204045 205055`;
  for (let code = 0; code <= 99; code++) {
    const g = String(code).padStart(2, '0') + '12+05';
    const { wind, shown } = windFor(row(g), 'XYZ', 6000);
    if (code >= 1 && code <= 36) assert.deepEqual(wind, [code * 10, 12], g);
    else if (code >= 51 && code <= 86) assert.deepEqual(wind, [(code - 50) * 10, 112], g);
    else { assert.equal(wind, null, g); assert.match(shown, /unreadable/i, g); assert.ok(shown.includes(g), g); }
  }
  assert.deepEqual(windFor(row('9900+05'), 'XYZ', 6000).wind, [0, 0]);
  for (const g of ['0000+05', '9912+05', '18X2+05', '181+05', '18123+05', '181205', '1812+5', '////']) {
    const { wind, shown } = windFor(row(g), 'XYZ', 6000);
    assert.equal(wind, null, g);
    assert.match(shown, /unreadable/i, g);
  }
});

test('an unreadable level is not replaced by the level next to it', () => {
  const text = `${HEADER}\nXYZ 1808 4512+05 2012+01 2015-05 2020-15 2025-25 203035 204045 205055`;
  for (const alt of [4500, 6000, 7500]) assert.equal(windFor(text, 'XYZ', alt).wind, null, String(alt));
  assert.deepEqual(windFor(text, 'XYZ', 3000).wind, [180, 8]);
  assert.deepEqual(windFor(text, 'XYZ', 9000).wind, [200, 12]);
});

test('a group with no temperature is read above 3,000 ft only as the lowest group, clearly in its column', () => {
  // "Temperature forecasts are not issued for altitudes within 2,500 ft of a location's elevation" (FAA-H-8083-28B 27.2.1.1).
  assert.match(FB, /SLC      9900    9900-02 2508-01/);
  assert.match(FB, /RNO      2005    2123\+06 2129\+01/);
  assert.deepEqual(windFor(FB, 'SLC', 6000).wind, [0, 0]);
  assert.deepEqual(windFor(FB, 'SLC', 9000).wind, [0, 0]);
  assert.deepEqual(windFor(FB, 'SLC', 12000).wind, [250, 8]);
  assert.deepEqual(windFor(FB, 'RNO', 6000).wind, [200, 5]);
  assert.deepEqual(windFor(FB, 'RNO', 9000).wind, [210, 23]);
  assert.deepEqual(windFor(FB, 'MBW', 9000).wind, [350, 20]); // lowest group is at 9,000
  assert.deepEqual(windFor(FB, 'BFF', 6000).wind, [340, 32]);

  // Not the lowest group in the row.
  const second = windFor(`${HEADER}\nXYZ 1808 1910    2012+01 2015-05 2020-15 2025-25 203035 204045 205055`, 'XYZ', 6000);
  assert.equal(second.wind, null);
  assert.match(second.shown, /unreadable/i);
  assert.equal(windFor(FB.replace('RNO      2005    2123+06', 'RNO      2005    2123   '), 'RNO', 9000).wind, null);

  // Lowest in the row, but the column is not clear: lost spacing, one space off, or a tab.
  for (const row of ['XYZ 1808 2012+01', 'XYZ       1808   2012+01', 'XYZ     1808     2012+01', 'XYZ\t1808\t2012+01']) {
    for (const alt of [6000, 7500, 9000]) assert.equal(windFor(`FT  3000    6000    9000\n${row}`, 'XYZ', alt).wind, null, `${row} ${alt}`);
  }
  // A full row starting above 3,000 ft must line up too.
  assert.deepEqual(windFor('FT  6000    9000\nXYZ 1808 2012+01', 'XYZ', 6000).wind, null);
  // No station is within 2,500 ft of 18,000 ft.
  assert.equal(windFor('FT  12000   18000   24000\nXYZ         2015    2020-25', 'XYZ', 18000).wind, null);
});

test('every group in the last real US bulletin is read', () => {
  const p = openNavlog();
  const bad = p.run(`(() => { const r = waParseFBText(${JSON.stringify(FB)}); return Object.entries(r.stations).flatMap(([id, m]) => Object.entries(m).filter(([, g]) => g.unreadable).map(([l, g]) => id + ' ' + l + ' ' + g.unreadable)); })()`);
  assert.deepEqual([...bad], []);
});

test('a short row whose columns were lost is unreadable, not guessed', () => {
  const clean = FB.replace(/\x1e/g, ''); // without the control character real bulletins start each row with
  const squeezed = clean.replace(/ {2,}/g, ' ');
  for (const [text, id] of [[squeezed, 'ABQ'], [clean.replace(/(ABQ|ALS) +/g, '$1 '), 'ABQ'], [clean.replace(/(ABQ|ALS) +/g, '$1 '), 'ALS']]) {
    for (const alt of [3000, 6000, 9000, 12000]) assert.equal(windFor(text, id, alt).wind, null, `${id} ${alt}`);
    assert.match(windFor(text, id, 9000).shown, /unreadable/i);
  }
  assert.deepEqual(windFor(squeezed, 'ATL', 6000).wind, [160, 26], 'a full row is still read in order');
});

test('a row with more groups than the header is unreadable', () => {
  const r = windFor('FT  3000    6000\nXYZ 1808 1910+12 2012+01', 'XYZ', 3000);
  assert.equal(r.wind, null);
  assert.match(r.shown, /unreadable/i);
});

test('two bulletins pasted together are refused, because their levels differ', () => {
  const r = windFor(`${FB}\nFT  45000    53000\nATL 280558 290450`, 'ATL', 6000);
  assert.equal(r.wind, null);
  assert.match(r.shown, /one (bulletin|table) at a time/i);
});

test('route winds: an impossible direction is unreadable, and a short row is not guessed', () => {
  const grid = (row) => `KDAB\nKORL\n3000\n6000\n${row}\n270° 10kts 27°C  280° 22kts 19°C`;
  assert.deepEqual(windFor(grid('268° 17kts 28°C  275° 20kts 20°C'), 'KDAB', 3000).wind, [268, 17]);
  assert.equal(windFor(grid('468° 17kts 28°C  275° 20kts 20°C'), 'KDAB', 3000).wind, null);
  assert.equal(windFor(grid('268° 17kts 28°C'), 'KDAB', 3000).wind, null);
  assert.equal(windFor('KDAB 400° 18kts', 'KDAB', 3000).wind, null);
  assert.deepEqual(windFor('KDAB 276° 18kts', 'KDAB', 3000).wind, [276, 18]);
});

/* ── Page text ── */

test('typing by hand and ForeFlight come first, and FB tables are labeled with where and when they ended', () => {
  const page = read('pages/navlog.html');
  const at = (text) => { const i = page.indexOf(text); assert.ok(i > 0, text); return i; };
  assert.ok(at('Type them in.') < at('Paste from ForeFlight.'));
  assert.ok(at('Paste from ForeFlight.') < at('FB tables: ended for the contiguous U.S., Alaska, and Hawaii'));
  assert.match(page, /has not been tested with text copied from the real app/);
  const r = windFor(FB, 'ATL', 6000);
  assert.match(r.shown, /old FB table/i);
  assert.match(r.shown, /do not use it for a flight/i);
  // Tables for other places, such as the West Pacific, did not end with the NAM model.
  assert.match(r.shown, /If it is for the contiguous U\.S\., Alaska, or Hawaii, it is an old FB table/);
  assert.match(r.shown, /anywhere else, check that its valid time covers your flight/);
  assert.doesNotMatch(page, /There is no current FB table to paste|<strong>⚠ This is an old FB table/);
  assert.doesNotMatch(windFor('KDAB 276° 18kts', 'KDAB', 3000).shown, /FB table/i);
});

test('printing shows what was typed in full, and leaves blank boxes blank', () => {
  const page = read('pages/navlog.html');
  assert.match(page, /td\[data-print\]::after\s*\{[^}]*content: attr\(data-print\)/);
  assert.match(page, /addEventListener\('beforeprint'/);
});

test('no fetch button, and no text that says winds are fetched', () => {
  const page = read('pages/navlog.html');
  assert.doesNotMatch(page, /nl-wa-fetch|waFetch|live fetch|fetch\(/i);
  assert.doesNotMatch(read('README.md'), /pulls winds aloft/i);
  assert.doesNotMatch(read('ROADMAP.md'), /live FB winds aloft fetch/i);
});

test('the reserve rule is stated next to the choice', () => {
  const page = read('pages/navlog.html');
  assert.match(page, /14 CFR 91\.151 requires 30 minutes by day and 45 minutes at night for airplanes under VFR/);
});
