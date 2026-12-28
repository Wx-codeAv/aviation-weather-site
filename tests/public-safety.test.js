// This repo is public. Fails if a tracked file holds a private key, a service token, or a path from someone's
// computer. It prints only the file and line number, never the text it found.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
// Built from pieces, so this file doesn't set itself off.
const PATTERNS = {
  'private key': new RegExp('-----BEGIN [A-Z0-9 ]*PRIVATE' + ' KEY'),
  'GitHub token': /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/,
  'Cloudflare token': /\bcf(?:ut|at|k)_[A-Za-z0-9_-]{30,}|\bv1\.0-[a-f0-9]{24}-[a-f0-9]{100,}|(?:cloudflare|\bcf)[\w -]{0,20}(?:token|key|secret)["'\s:=]{1,6}[A-Za-z0-9_-]{37,}/i,
  'AWS key': /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|aws_secret_access_key["'\s:=]{1,6}[A-Za-z0-9/+]{40}/i,
  'Google key': /\bAIza[A-Za-z0-9_-]{35}|\bya29\.[A-Za-z0-9_-]{20,}|\bGOCSPX-[A-Za-z0-9_-]{20,}/,
  'local path': /\b[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\|\/)|(?:^|[\s"'`(=])\/(?:c\/Users|Users|home)\/[a-z0-9._-]+\//i,
};

function problems(name, text) {
  return text.split('\n').flatMap((line, i) => Object.entries(PATTERNS)
    .filter(([, pattern]) => pattern.test(line)).map(([kind]) => `${name}:${i + 1} ${kind}`));
}

test('no tracked file holds a private key, a token, or a local path', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(files.length > 50);
  const found = files.filter((f) => fs.existsSync(path.join(ROOT, f)))
    .flatMap((f) => problems(f, fs.readFileSync(path.join(ROOT, f), 'latin1')));
  assert.ok(!found.length, `Found in: ${found.join(', ')}`);
});

test('each pattern catches a made-up example, and the message never shows the value', () => {
  const x = (n) => 'aB3'.repeat(n).slice(0, n);
  const examples = {
    'private key': ['-----BEGIN RSA PRIVATE' + ' KEY-----', '-----BEGIN PRIVATE' + ' KEY-----'],
    'GitHub token': ['gh' + 'p_' + x(36), 'github' + '_pat_' + x(50)],
    'Cloudflare token': ['CLOUDFLARE_API_' + 'TOKEN=' + x(40), 'cf' + 'ut_' + x(40)],
    'AWS key': ['AK' + 'IA' + 'ABCDEFGH12345678', 'aws_secret_' + 'access_key = ' + x(40)],
    'Google key': ['AI' + 'za' + x(35)],
    'local path': ['C:' + '\\Users\\someone', 'c:' + '/Us' + 'ers/someone/x', '"C:' + '\\\\Users\\\\someone"', ' /ho' + 'me/someone/x'],
  };
  assert.deepEqual(Object.keys(examples).sort(), Object.keys(PATTERNS).sort());
  for (const [kind, list] of Object.entries(examples)) {
    for (const value of list) {
      const found = problems('file.txt', `first line\n${value}`);
      assert.ok(found.includes(`file.txt:2 ${kind}`), kind);
      assert.ok(found.every((message) => !message.includes(value)), kind);
    }
  }
});

test('secret files can\'t be added by accident', () => {
  const ignored = (file) => { try { execFileSync('git', ['check-ignore', '-q', '--no-index', file], { cwd: ROOT }); return true; } catch { return false; } };
  for (const file of ['.dev.vars', '.dev.vars.local', '.wrangler/state', 'a.pem', 'a.key', '.env']) assert.ok(ignored(file), file);
  assert.equal(ignored('js/main.js'), false);
});
