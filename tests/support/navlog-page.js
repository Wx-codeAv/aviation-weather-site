// Runs the Nav Log page's own script, unmodified, against a small fake page.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const KEY = 'crosswindwx.navlog.v1';

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const plain = (html) => decode(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

function openNavlog({ saved = null } = {}) {
  const html = read('pages/navlog.html');
  const script = html.slice(html.lastIndexOf('<script>\n') + 9, html.indexOf('</script>', html.lastIndexOf('<script>\n')));
  const els = {};
  const alerts = [];
  const store = {};
  if (saved !== null) store[KEY] = typeof saved === 'string' ? saved : JSON.stringify(saved);

  function make(id, props = {}) {
    const listeners = {};
    let inner = '';
    return Object.assign({
      id, value: '', className: '', title: '', style: {}, dataset: {}, disabled: false, checked: false, files: [],
      get innerHTML() { return inner; },
      set innerHTML(v) { inner = String(v); },
      get textContent() { return plain(inner); },
      set textContent(v) { inner = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      fire(type, event = {}) { for (const fn of listeners[type] || []) fn.call(this, Object.assign({ target: this, preventDefault() {} }, event)); },
      classList: { add() {}, remove() {}, toggle() { return false; } },
      click() {},
    }, props);
  }

  // The real page's data-meta fields, so typing in them goes through the page's own handlers.
  const meta = [...html.matchAll(/<(input|select|textarea)\b[^>]*data-meta="(\w+)"[^>]*>/g)].map((m) => {
    const attr = (name) => (m[0].match(new RegExp(`\\b${name}="([^"]*)"`)) || [])[1];
    const el = make(attr('id') || '', { tagName: m[1].toUpperCase(), type: attr('type') || 'text', value: attr('value') || '', dataset: { meta: m[2] } });
    if (attr('id')) els[attr('id')] = el;
    return el;
  });

  const document = {
    getElementById: (id) => (els[id] = els[id] || make(id)),
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '[data-meta]' ? meta : []),
    addEventListener() {},
    createElement: () => make('created'),
  };
  let ids = 0;
  const context = {
    console: { log() {}, error() {}, warn() {} }, document, URL, Blob, setTimeout: () => 0,
    crypto: { randomUUID: () => `new-id-${++ids}` },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    FileReader: class { readAsText(file) { this.onload({ target: { result: file.text } }); } },
    alert: (m) => alerts.push(String(m)), confirm: () => true,
  };
  context.addEventListener = () => {};
  context.window = context;
  vm.createContext(context);
  for (const file of ['js/poh-c172s.js', 'js/poh-interp.js', 'js/navlog-math.js']) vm.runInContext(read(file), context, { filename: file });
  vm.runInContext(script, context, { filename: 'pages/navlog.html' });

  const el = (id) => document.getElementById(id);
  return {
    el, alerts, store, context,
    run: (code) => vm.runInContext(code, context),
    state: () => JSON.parse(vm.runInContext('JSON.stringify(state)', context)),
    shown: (id) => plain(el(id).innerHTML),
    html: () => Object.values(els).map((e) => e.innerHTML).join('\n'),
    typeMeta(field, value) { const e = meta.find((m) => m.dataset.meta === field && m.type !== 'radio'); e.value = value; e.fire('input'); },
    typeLeg(i, field, value) { const lid = vm.runInContext(`state.legs[${i}].id`, context); el('nl-tbody').fire('input', { target: { value: String(value), dataset: { lid, field } } }); },
    button(i, action) { const lid = vm.runInContext(`state.legs[${i}].id`, context); const btn = make('btn', { dataset: { lid, action } }); el('nl-tbody').fire('click', { target: { closest: () => btn } }); },
    legCell(i, name) { return plain(el(`nl-${name}-${vm.runInContext(`state.legs[${i}].id`, context)}`).innerHTML); },
    importFile(data) { const input = el('nl-file-input'); input.files = [{ text: typeof data === 'string' ? data : JSON.stringify(data) }]; input.fire('change'); },
    paste(text) { el('nl-wa-paste-text').value = text; el('nl-wa-parse-paste').fire('click'); },
    apply() { el('nl-wa-apply').fire('click'); },
  };
}

const leg = (over = {}) => ({ id: 'x', fix: '', alt: '', tc: '', wd: '', ws: '', tas: 110, varDeg: 6, dev: 0, dist: '', gph: 8.5, navFreq: '', navId: '', ate: '', ata: '', ...over });
const goodLeg = (over = {}) => leg({ fix: 'KDAB', tc: 90, wd: 90, ws: 0, tas: 120, varDeg: 0, dist: 60, gph: 10, ...over });
const log = (legs, meta = {}) => ({ version: 1, meta: { fuelOb: 40, reserveMin: 30, defaultGph: 10, etdUtc: '14:00', ...meta }, legs });

module.exports = { openNavlog, leg, goodLeg, log, read, KEY };
