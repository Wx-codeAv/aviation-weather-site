// Guards for weather facts that were wrong once: freezing rain, freezing level, rime range, AIRMETs, known icing.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const list = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.html')).map((f) => path.posix.join(dir, f));
const PAGES = ['index.html', '404.html', ...list('pages'), ...list('pages/learn')];
// Tags out and whitespace folded, so a line break or a <strong> can't hide a phrase.
const text = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
const L = (name) => text(`pages/learn/${name}.html`);

const WRONG_FREEZING_RAIN = [
  /positive\W+(then\W+)?negative\W+(then\W+)?positive/i,
  /rain (that )?form(s|ing)? above the warm layer/i,
  /below the upper cold layer/i,
  /two altitude bands with temperatures above 0/i,
];

test('the freezing rain guard catches each wrong sentence the pages used to have', () => {
  const old = ['a positive-negative-positive pattern with altitude', 'Rain forms above the warm layer and falls as liquid', 'Rain forming above the warm layer', 'freezing rain risk below the upper cold layer', 'positive, then negative, then positive'];
  for (const s of old) assert.ok(WRONG_FREEZING_RAIN.some((re) => re.test(s)), s);
});

test('no page gives the wrong freezing rain pattern, and three lessons give the right one', () => {
  for (const page of PAGES) for (const re of WRONG_FREEZING_RAIN) assert.doesNotMatch(text(page), re, page);
  for (const name of ['icing', 'winds-aloft-jet-stream', 'fronts-pressure-systems']) {
    assert.match(L(name), /negative, positive, negative/i, name);
    assert.match(L(name), /in the cold layer below/, name);
  }
});

test('the freezing level example matches the arithmetic everywhere', () => {
  const level = 6000 + ((9000 - 6000) * 3) / (3 - -1);
  assert.equal(level, 8250);
  const lesson = L('winds-aloft-jet-stream');
  assert.equal((lesson.match(/8,250 ft/g) || []).length, 2);
  assert.doesNotMatch(lesson, /8,500 ft/);
  assert.doesNotMatch(lesson, /in clouds at or below the freezing level/i);
});

test('the KMCI to KDEN scenario uses the real distance and its times follow from it', () => {
  const rad = (d) => (d * Math.PI) / 180;
  const [a, b, c, d] = [39.2976, -94.7139, 39.8617, -104.6731].map(rad);
  const nm = (Math.acos(Math.sin(a) * Math.sin(c) + Math.cos(a) * Math.cos(c) * Math.cos(d - b)) * 180 * 60) / Math.PI;
  assert.equal(Math.round(nm / 10) * 10, 460);
  const lesson = L('winds-aloft-jet-stream');
  for (const [gs, hours] of [[155 - 23, '3.5'], [155 - 48, '4.3']]) {
    assert.equal((460 / gs).toFixed(1), hours);
    assert.ok(lesson.includes(`460 nm / ${gs} kt = ${hours} hours`), hours);
  }
  assert.doesNotMatch(lesson, /540 nm/);
  assert.equal(Math.round((50 / (120 - 50)) * 100), 71);
  assert.equal(Math.round((50 / (155 - 50)) * 100), 48);
});

test('the winds aloft lesson and the icing lesson give the same ice temperature ranges', () => {
  assert.match(L('winds-aloft-jet-stream'), /At −12°C, expect mixed ice\. .*?rime colder than −15°C, mixed from −10°C to −15°C, and clear warmer than −10°C \(FAA-H-8083-28 §20\.3\.4\)/);
  assert.match(L('icing'), /Clear ice warmer than −10°C \(down to 0°C\)\. Mixed −10°C to −15°C\. Rime colder than −15°C/);
  for (const page of PAGES) assert.doesNotMatch(text(page), /typical rime|mixed to clear territory/, page);
});

test('the G-AIRMET is taught as the product for the contiguous U.S.', () => {
  const lesson = L('airmets-sigmets');
  assert.match(lesson, /text AIRMET ended there on January 27, 2025/);
  assert.match(lesson, /around 0245, 0845, 1445, and 2045 UTC/);
  assert.match(lesson, /0-, 3-, 6-, 9- and 12-hour forecasts/);
  assert.match(lesson, /Alaska and Hawaii only/);
  // Outside that lesson, an AIRMET named without the G must be about Alaska or Hawaii.
  for (const page of PAGES.filter((p) => !p.endsWith('airmets-sigmets.html'))) {
    for (const m of text(page).matchAll(/(?<![-\w])AIRMET (Sierra|Tango|Zulu)/g)) assert.match(text(page).slice(m.index - 60, m.index), /Alaska and Hawaii/, `${page}: ${m[0]}`);
  }
});

test('no page says an AIRMET alone legally creates known icing, and the advice to stay out remains', () => {
  for (const page of PAGES) {
    const t = text(page);
    assert.doesNotMatch(t, /creates? "?known icing conditions"? legally|creates known icing conditions|makes (those )?conditions "?known|made conditions "?known icing|legal threshold \(known icing/i, page);
  }
  for (const name of ['airmets-sigmets', 'icing']) {
    assert.match(L(name), /a reasonable pilot would expect a substantial likelihood of ice formation on the aircraft based upon all information available to that pilot/, name);
    assert.match(L(name), /non-FIKI aircraft should stay out of cloud and precipitation/, name);
  }
  assert.match(L('icing'), /preflight no-go/);
  assert.match(L('airmets-sigmets'), /Non-FIKI aircraft should not enter known icing conditions\. This is not just advice/);
});
