// Checks on the wording of every page: symbols the fonts change, retired products, and hail size.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const list = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.html')).map((f) => path.posix.join(dir, f));
const PAGES = ['index.html', '404.html', ...list('pages'), ...list('pages/learn')];
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('no page writes "less than 3" as a symbol the fonts draw as a heart', () => {
  assert.ok(PAGES.length >= 23);
  for (const page of PAGES) assert.doesNotMatch(read(page), /(&lt;|<)3(?!\d)/, page);
});

test('every page that gives the severe Convective SIGMET hail size says 3/4 inch', () => {
  assert.match(read('pages/learn/airmets-sigmets.html'), /Hail ≥ 3\/4 inch in diameter/);
  for (const page of PAGES) assert.doesNotMatch(read(page), /hail (≥|of|at least) (1\/2|½)/i, page);
});

test('the winds aloft lesson says the coded table ended and names the replacement', () => {
  const lesson = read('pages/learn/winds-aloft-jet-stream.html');
  assert.match(lesson, /The coded table ended on November 3, 2026/);
  assert.match(lesson, /We recommend using the GFA wind and temperature forecast/);
  assert.match(lesson, /Reading the retired FB code/);
  assert.match(lesson, /<strong>example data<\/strong>, not a real forecast/);
  assert.doesNotMatch(lesson, /You pull the 12-hour FB/);
});

test('the -RA tooltip says light rain', () => {
  assert.match(read('index.html'), /data-tip="Light rain">-RA</);
});

test('every page has one main landmark, a skip link to it, and named navigation', () => {
  for (const page of PAGES) {
    const html = read(page);
    assert.equal((html.match(/<main\b/g) || []).length, 1, page);
    assert.match(html, /<body>\s*<a class="skip-link" href="#main">/, page);
    assert.match(html, /<main id="main" tabindex="-1">/, page);
    const names = [...html.matchAll(/<nav\b([^>]*)>/g)].map((m) => (m[1].match(/aria-label="([^"]+)"/) || [])[1]);
    assert.ok(names.every(Boolean), `${page}: unnamed nav`);
    assert.equal(new Set(names).size, names.length, `${page}: repeated nav name`);
  }
});

test('every table that scrolls sideways can be reached and scrolled by keyboard', () => {
  for (const page of PAGES) {
    for (const [tag] of read(page).matchAll(/<div[^>]*overflow-x: auto[^>]*>/g)) assert.match(tag, /role="region" aria-label="[^"]+" tabindex="0"/, `${page}: ${tag}`);
  }
});

test('the text colors reach 4.5:1 on every surface, in both themes', () => {
  const css = read('css/main.css');
  const block = (start) => css.slice(css.indexOf(start), css.indexOf('}', css.indexOf(start)));
  const colors = (text) => Object.fromEntries([...text.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
  const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  for (const start of [':root {', 'html[data-theme="dark"] {']) {
    const c = colors(block(start));
    for (const text of ['ink', 'ink-soft', 'sage', 'rust', 'sky', 'sun-text']) {
      for (const surface of ['surface', 'buff', 'buff-dark']) assert.ok(ratio(c[text], c[surface]) >= 4.5, `${start} --${text} on --${surface}: ${ratio(c[text], c[surface]).toFixed(2)}`);
    }
  }
});
