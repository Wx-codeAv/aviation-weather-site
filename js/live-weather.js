/* ============================================================
   CrosswindWx: live-weather.js
   Gets the latest METAR and TAF for one airport from our small lookup service, checks their age,
   and hands the raw text to the same decoders and minimums check that pasted text uses.
   Relies on metar-decoder.js, taf-decoder.js, wind-math.js (findAirport), and minimums-check.js.
   ============================================================ */

// The one place the lookup service's address goes, with no path: 'https://name.example.workers.dev'
// While it is empty, the lookup doesn't appear. When you set it, add the same address to connect-src
// in pages/decoder.html. tests/live-weather.test.js checks that the two match.
const LIVE_WEATHER_URL = 'https://crosswindwx-weather.crosswindwx.workers.dev';

// The service answers only this site. Anywhere else, such as the conference copy on a laptop, every lookup would fail,
// so the lookup doesn't appear. Don't add a switch: to test locally, load this address in a test browser and route it
// to the local files.
const LIVE_SITE = 'https://crosswindwx.com';

const LIVE_MINUTE = 60000;
const LIVE_HOUR = 60 * LIVE_MINUTE;
const METAR_OLD_MS = 75 * LIVE_MINUTE;
const METAR_TOO_OLD_MS = 2 * LIVE_HOUR;
const TAF_OLD_MS = 8 * LIVE_HOUR;
const LIVE_FUTURE_MS = 10 * LIVE_MINUTE;    // a report time further ahead than this is an error
const LIVE_WAIT_MS = 15000;

const LIVE_REASONS = {
  source_timeout: 'aviationweather.gov took too long to answer.',
  source_down: 'aviationweather.gov didn\'t answer properly.',
  source_busy: 'aviationweather.gov is turning requests away right now.',
  bad_reply: 'The reply wasn\'t a report for this airport.',
  bad_id: 'That airport ID isn\'t valid.',
  too_many_lookups: 'There were too many lookups from this internet connection. Wait a minute and try again.',
  busy: 'The lookup service is at its limit. Wait a minute and try again.',
  unreachable: 'The lookup service can\'t be reached. Check your internet connection.',
  slow: 'The lookup service took too long to answer.',
};
const liveReason = (code) => LIVE_REASONS[code] || 'The lookup service had a problem.';

// ── Time ─────────────────────────────────────────────────────

const twoDigits = (n) => String(n).padStart(2, '0');
function liveStamp(ms) {
  const d = new Date(ms);
  return twoDigits(d.getUTCDate()) + twoDigits(d.getUTCHours()) + twoDigits(d.getUTCMinutes());
}
const liveZ = (ms) => `D${liveStamp(ms).slice(0, 2)} ${liveStamp(ms).slice(2, 4)}:${liveStamp(ms).slice(4)}Z`;

// A TAF can write midnight as hour 24 of the day before.
function sameDayHour(ms, ddhh) {
  return ddhh.endsWith('24')
    ? liveStamp(ms) === liveStamp(ms).slice(0, 2) + '0000' && liveStamp(ms - LIVE_HOUR).slice(0, 2) === ddhh.slice(0, 2)
    : liveStamp(ms) === ddhh + '00';
}

function liveAge(ms) {
  const minutes = Math.floor(ms / LIVE_MINUTE);
  if (minutes < 1) return 'less than a minute';
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return plural(minutes, 'minute');
  const rest = minutes % 60;
  return plural(Math.floor(minutes / 60), 'hour') + (rest ? ` ${plural(rest, 'minute')}` : '');
}

// A report can carry a time a few minutes ahead. Say so, and never call it "ago".
const liveAgo = (age) => (age < 0 ? `${liveAge(-age)} ahead of the current time` : `${liveAge(age)} ago`);

// The server's time plus the time passed since the lookup started. performance.now() can stop while a
// device sleeps, and the device's clock can be changed, so use whichever says more time has passed.
// Both mistakes then make a report look older, never newer.
function liveNow(clock) {
  return clock.server + Math.max(0, Date.now() - clock.wall, performance.now() - clock.steady);
}

// ── Checks ───────────────────────────────────────────────────
// Each returns { state, tone, line, note, raw, decode }. Only decode: true may reach a decoder, so a
// category and a minimums result can never show in any other state.

const LIVE_NOT_GOOD = 'This doesn\'t mean the weather is good.';
const stop = (state, line, note = '', raw = '') => ({ state, tone: 'red', line, note, raw, decode: false });

// Problems that METARs and TAFs share, or null.
function liveProblem(kind, report, id) {
  if (!report || !['ok', 'none', 'error'].includes(report.status)) return stop('error', `Couldn't load the ${kind}.`, liveReason('bad_reply'));
  if (report.status === 'error') return stop('error', `Couldn't load the ${kind}.`, liveReason(report.error));
  if (report.status === 'none') {
    return kind === 'METAR'
      ? stop('none', `No METAR found for ${id}.`, `${LIVE_NOT_GOOD} Check the ID, or get a briefing.`)
      : stop('none', 'No TAF found for this airport.', `${LIVE_NOT_GOOD} Many airports don't have a TAF.`);
  }
  const start = kind === 'METAR' ? /^(?:METAR|SPECI) (?:COR )?([A-Z][A-Z0-9]{3}) / : /^TAF (?:(?:AMD|COR) )?([A-Z][A-Z0-9]{3}) /;
  const match = typeof report.raw === 'string' && report.raw.length <= 4000 && report.raw.match(start);
  if (!match || match[1] !== id) return stop('error', `Couldn't load the ${kind}.`, liveReason('bad_reply'));
  return null;
}

function checkLiveMetar(report, id, now) {
  const problem = liveProblem('METAR', report, id);
  if (problem) return problem;
  const raw = report.raw;
  const [, stamp, rest] = raw.match(/ (\d{6})Z\b(.*)$/) || [];
  if (rest && /^ (?:(?:AUTO|COR) )*NIL\b/.test(rest)) {
    return stop('nil', `The latest METAR for ${id} says NIL, which means there is no report.`, LIVE_NOT_GOOD, raw);
  }
  const at = report.observed;
  if (!stamp || !Number.isSafeInteger(at) || liveStamp(at) !== stamp) {
    return stop('mismatch', 'The time in this METAR doesn\'t match the time from aviationweather.gov.', 'Its age isn\'t known, so it isn\'t decoded.', raw);
  }
  const age = now - at;
  if (age < -LIVE_FUTURE_MS) return stop('future', `This METAR's time, ${liveZ(at)}, is in the future.`, 'That is an error, so it isn\'t decoded.', raw);
  const line = `METAR observed ${liveZ(at)}, ${liveAgo(age)}`;
  if (age > METAR_TOO_OLD_MS) return stop('tooold', line, 'Too old to use.', raw);
  if (age >= METAR_OLD_MS) return { state: 'old', tone: 'amber', line, note: 'Old report. A newer one should exist.', raw, decode: true };
  return { state: 'ok', tone: 'ok', line, note: '', raw, decode: true };
}

function checkLiveTaf(report, id, now) {
  const problem = liveProblem('TAF', report, id);
  if (problem) return problem;
  const raw = report.raw;
  const [, stamp, from, to, rest] = raw.match(/ (\d{6})Z\b(?: (\d{4})\/(\d{4})\b)?(.*)$/) || [];
  if (rest && /^ NIL\b/.test(rest)) return stop('nil', `The latest TAF for ${id} says NIL, which means there is no forecast.`, LIVE_NOT_GOOD, raw);
  if (rest && /^ (?:CNL|CNCL|CANCELL?ED)\b/.test(rest)) return stop('canceled', `The TAF for ${id} was canceled.`, `${LIVE_NOT_GOOD} Get a briefing.`, raw);
  const times = [report.issued, report.from, report.to];
  if (!stamp || !from || !times.every(Number.isSafeInteger) || liveStamp(report.issued) !== stamp
    || !sameDayHour(report.from, from) || !sameDayHour(report.to, to)) {
    return stop('mismatch', 'The times in this TAF don\'t match the times from aviationweather.gov.', 'Its age isn\'t known, so it isn\'t decoded.', raw);
  }
  const age = now - report.issued;
  if (age < -LIVE_FUTURE_MS) return stop('future', `This TAF's issue time, ${liveZ(report.issued)}, is in the future.`, 'That is an error, so it isn\'t decoded.', raw);
  const line = `TAF issued ${liveZ(report.issued)}, ${liveAgo(age)}. Valid ${liveZ(report.from)} to ${liveZ(report.to)}`;
  if (now >= report.to) return stop('expired', line, 'This TAF has expired.', raw);
  if (age > TAF_OLD_MS) return { state: 'old', tone: 'amber', line, note: 'Old forecast. A newer one may exist.', raw, decode: true };
  if (now < report.from) return { state: 'early', tone: 'ok', line, note: `Its valid period hasn't started yet. It starts at ${liveZ(report.from)}.`, raw, decode: true };
  return { state: 'ok', tone: 'ok', line, note: '', raw, decode: true };
}

// ── Page ─────────────────────────────────────────────────────

const LIVE_KINDS = {
  metar: { name: 'METAR', output: 'decoder-output', check: checkLiveMetar },
  taf: { name: 'TAF', output: 'taf-output', check: checkLiveTaf },
};
let live = null;          // the answer on screen: { id, clock, reply, fetched, drawn, states }
let liveTurn = 0;         // goes up with each lookup and each paste, so a slow answer can tell it's out of date
let liveAbort = null;
const liveEl = (id) => document.getElementById(id);

const liveActiveKind = () => (liveEl('taf-section').hidden ? 'metar' : 'taf');

function liveCover(on) {
  for (const id of ['live-status', 'decoder-output', 'taf-output']) liveEl(id).classList.toggle('live-covered', on);
}

// Ends the live result, if any. Pasting calls this, so a live time never sits above pasted weather.
function liveClear() {
  liveTurn++;
  if (liveAbort) liveAbort.abort();
  liveAbort = null;
  live = null;
  liveEl('live-status').hidden = true;
  liveEl('live-reports').hidden = true;
  liveEl('live-error').textContent = '';
  liveEl('live-say').textContent = '';
  liveCover(false);
}

// Brings the live result into view, so a warning is never left off screen on a phone.
const liveScroll = () => liveEl('live-status').scrollIntoView({ behavior: 'smooth', block: 'start' });

function liveFail(text) {
  liveEl('live-status').hidden = false;
  liveEl('live-reports').hidden = true;
  liveEl('live-error').textContent = text;
  liveEl('live-say').textContent = text;
  liveScroll();
}
const liveLoadFail = (code) => liveFail(`Couldn't load the weather. ${liveReason(code)} You can still paste a report.`);

function liveShowReport(kind, result) {
  const set = (part, text) => {
    const el = liveEl(`live-${kind}-${part}`);
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !text;
  };
  liveEl(`live-${kind}`).dataset.tone = result.tone;
  set('line', result.line);
  set('note', result.note);
  set('raw', result.decode ? '' : result.raw);   // a decoded report shows its raw text below
  liveEl(`live-${kind}-show`).hidden = !(result.decode && liveActiveKind() !== kind);
}

// Works out both ages again, and hides a decoded report the moment it may no longer be used.
function liveUpdate() {
  if (!live) return;
  const now = liveNow(live.clock);
  const active = liveActiveKind();
  const news = [];
  for (const [kind, { name, output, check }] of Object.entries(LIVE_KINDS)) {
    let result = check(live.reply[kind], live.id, now);
    if (result.decode && kind === active && live.drawn !== kind) {
      try {
        liveDraw(kind, result.raw, now);
        live.drawn = kind;
      } catch (e) {
        live.reply[kind] = { status: 'error', error: 'bad_reply' };
        result = check(live.reply[kind], live.id, now);
      }
    }
    if (!(result.decode && kind === active)) {
      liveEl(output).hidden = true;
      if (live.drawn === kind) live.drawn = null;
    }
    liveShowReport(kind, result);
    if (live.states[kind] !== result.state) {
      live.states[kind] = result.state;
      news.push(`${result.line.startsWith(name) ? '' : `${name}: `}${result.line}. ${result.note}`.replace(/\.\. /, '. ').trim());
    }
  }
  if (news.length) liveEl('live-say').textContent = news.join(' ');
}

// The same decoders and the same minimums check as pasted text.
function liveDraw(kind, raw, now) {
  if (kind === 'metar') {
    const parsed = parseMetar(raw);
    if (parsed.station !== live.id) throw new Error('station');
    renderDecoder(parsed);
  } else {
    const parsed = parseTaf(raw);
    if (parsed.station !== live.id || tafNothingReadable(parsed)) throw new Error('station');
    renderTaf(parsed, new Date(now));
  }
}

// The page calls this after the METAR or TAF tab changes, which hides both outputs.
function liveTabChanged() {
  if (!live) return;
  live.drawn = null;
  liveUpdate();
  liveScroll();
}

// Three letters are looked up in the airport file. Never add a K by guessing: it's wrong for Alaska and Hawaii.
async function liveAirportId(typed) {
  const id = typed.trim().toUpperCase();
  if (/^[A-Z][A-Z0-9]{3}$/.test(id)) return id;
  if (/^[A-Z0-9]{3}$/.test(id)) {
    const airport = findAirport(await loadMinimumsAirports(), id);
    if (airport) return airport.id;
  }
  return null;
}

async function liveLookup() {
  liveClear();
  const turn = liveTurn;
  for (const id of ['decoder-output', 'taf-output', 'decoder-error', 'taf-error']) liveEl(id).hidden = true;

  const typed = liveEl('live-id').value;
  let id = null;
  try { id = await liveAirportId(typed); } catch (e) { /* the airport file didn't load, so ask for four letters */ }
  if (turn !== liveTurn) return;
  if (!id) { liveFail('Enter the four-letter airport ID, such as KMCI or PANC.'); return; }

  liveEl('live-status').hidden = false;
  liveEl('live-error').textContent = `Getting the latest weather for ${id}.`;
  liveEl('live-say').textContent = `Getting the latest weather for ${id}.`;
  liveScroll();

  const abort = new AbortController();
  liveAbort = abort;
  let slow = false;
  const timer = setTimeout(() => { slow = true; abort.abort(); }, LIVE_WAIT_MS);
  // Start counting before the request, so time spent waiting makes a report look older, never newer.
  const clock = { wall: Date.now(), steady: performance.now() };
  let reply;
  try {
    const response = await fetch(`${LIVE_WEATHER_URL}/wx?id=${id}`, {
      signal: abort.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    });
    reply = await response.json();
    if (turn !== liveTurn) return;
    if (!response.ok) { liveLoadFail(reply && reply.error); return; }
  } catch (e) {
    if (turn !== liveTurn) return;
    liveLoadFail(slow ? 'slow' : e instanceof SyntaxError ? 'bad_reply' : 'unreachable');
    return;
  } finally {
    clearTimeout(timer);
  }
  if (!reply || reply.id !== id || !Number.isSafeInteger(reply.now) || !Number.isSafeInteger(reply.fetched)) { liveLoadFail('bad_reply'); return; }

  clock.server = reply.now;
  live = { id, clock, reply: { metar: reply.metar, taf: reply.taf }, drawn: null, states: {} };
  liveEl('live-title').textContent = id;
  liveEl('live-fetched').textContent = liveZ(reply.fetched);
  liveEl('live-error').textContent = '';
  liveEl('live-reports').hidden = false;
  liveUpdate();
  liveScroll();   // the age comes first, then the decode
}

// While the page is out of sight, everything live is covered. It is uncovered only after the ages are worked out again.
function liveHide() { if (live) liveCover(true); }
function liveWake() {
  if (!live || document.visibilityState === 'hidden') return;
  liveUpdate();
  liveCover(false);
}

document.addEventListener('DOMContentLoaded', () => {
  const box = liveEl('live-lookup');
  if (!LIVE_WEATHER_URL || location.origin !== LIVE_SITE || !box) return;
  box.hidden = false;
  liveEl('live-go').addEventListener('click', liveLookup);
  liveEl('live-id').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); liveLookup(); } });
  for (const id of ['btn-decode', 'btn-example', 'btn-decode-taf', 'btn-example-taf']) liveEl(id).addEventListener('click', liveClear);
  for (const kind of Object.keys(LIVE_KINDS)) liveEl(`live-${kind}-show`).addEventListener('click', () => selectProductTab(liveEl(`tab-${kind}`), true));

  setInterval(liveWake, 1000);
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? liveHide() : liveWake()));
  document.addEventListener('freeze', liveHide);
  document.addEventListener('resume', liveWake);
  window.addEventListener('pagehide', liveHide);
  window.addEventListener('pageshow', liveWake);
  window.addEventListener('focus', liveWake);
  window.addEventListener('beforeprint', liveWake);
});
