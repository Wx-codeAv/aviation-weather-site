// Checks on the wording of every page: symbols the fonts change, retired products, and hail size.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const list = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.html')).map((f) => path.posix.join(dir, f));
const PAGES = ['index.html', ...list('pages'), ...list('pages/learn')];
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
