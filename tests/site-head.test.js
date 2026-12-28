// Checks on link previews, the content security policy, hosted fonts, the sitemap, and the 404 page.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sitePages, toRepoPath } = require('../scripts/bump-assets');

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const ALL = sitePages().map(toRepoPath);
const PAGES = ALL.filter((p) => p !== '404.html');
const SITE = 'https://crosswindwx.com/';
const address = (page) => SITE + (page === 'index.html' ? '' : page);

test('every page has its own canonical link and link preview', () => {
  assert.equal(PAGES.length, 23);
  for (const page of PAGES) {
    const html = read(page);
    const title = html.match(/<title>(.*?)<\/title>/)[1];
    const description = html.match(/<meta name="description" content="([^"]*)">/)[1];
    for (const tag of [
      `<link rel="canonical" href="${address(page)}">`,
      `<meta property="og:url" content="${address(page)}">`,
      `<meta property="og:title" content="${title}">`,
      `<meta property="og:description" content="${description}">`,
      `<meta property="og:image" content="${SITE}assets/images/social-preview.png">`,
    ]) assert.equal(html.split(tag).length, 2, `${page}: ${tag}`);
  }
});

test('the preview image is a 1200 by 630 PNG', () => {
  const png = fs.readFileSync(path.join(ROOT, 'assets/images/social-preview.png'));
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});

test('every page sets the content security policy before anything can load', () => {
  for (const page of ALL) {
    const html = read(page);
    const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
    assert.ok(policy, page);
    assert.ok(policy.index < html.search(/<script|<link|<style/), page);
    assert.match(policy[1], /(^|; )connect-src 'self'( |;|$)/, page);
    for (const rule of ["default-src 'self'", "font-src 'self'", "object-src 'none'", "base-uri 'none'"]) assert.ok(policy[1].split('; ').includes(rule), `${page}: ${rule}`);
    // The decoder may name one outside address, the lookup service. tests/live-weather.test.js checks which.
    const rest = page === 'pages/decoder.html' ? policy[1].replace(/connect-src 'self' https:\/\/[a-z0-9.-]+(;|$)/, "connect-src 'self'$1") : policy[1];
    assert.doesNotMatch(rest, /https?:|\*/, page);
  }
});

test('fonts come from this site, with their licenses', () => {
  const css = read('css/main.css');
  assert.doesNotMatch(css, /@import|googleapis|gstatic/);
  const files = [...css.matchAll(/url\('\.\.\/(assets\/fonts\/[^']+)'\)/g)].map((m) => m[1]);
  assert.ok(files.length >= 3);
  for (const file of files) assert.equal(fs.readFileSync(path.join(ROOT, file)).toString('latin1', 0, 4), 'wOF2', file);
  for (const font of ['Anton', 'Manrope', 'JetBrains-Mono']) assert.match(read(`assets/fonts/${font}-OFL.txt`), /SIL OPEN FONT LICENSE Version 1\.1/i);
});

test('the sitemap lists every page once, and robots.txt points to it', () => {
  const listed = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(listed.sort(), PAGES.map(address).sort());
  assert.match(read('robots.txt'), /^Sitemap: https:\/\/crosswindwx\.com\/sitemap\.xml$/m);
});

test('the 404 page works at any address and stays out of search', () => {
  const html = read('404.html');
  assert.match(html, /<meta name="robots" content="noindex">/);
  for (const [, link] of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
    assert.match(link, /^(\/|#)/, link);
    if (link.startsWith('/')) assert.ok(fs.existsSync(path.join(ROOT, link.split('?')[0])), link);
  }
});
