/* ============================================================
   CrosswindWx: navlog-math.js
   The Nav Log's math and winds aloft parsers, moved out of
   pages/navlog.html so tests can load them. No page access.
   Math references: FAA-H-8083-25C Chapter 16.

   Variation here is signed the Nav Log way: West is positive (add),
   East is negative (subtract). That is the opposite sign from
   js/wind-math.js, where East is positive.
   ============================================================ */

/* ── TEXT ── */

// Everything typed, pasted, or loaded from a file goes through this before it is put into HTML.
function escHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ── ROUNDING ──
   Fuel and time you need never round down. Fuel and time you have left never round up.
   The tiny slack keeps 10.000000000000002 from becoming 11. */
function ceilTo(x, decimals) {
  const k = Math.pow(10, decimals || 0);
  return Math.ceil(x * k - 1e-6) / k;
}
function floorTo(x, decimals) {
  const k = Math.pow(10, decimals || 0);
  return Math.floor(x * k + 1e-6) / k;
}
function fmtFuelNeeded(gal) { return ceilTo(gal, 1).toFixed(1); }
function fmtFuelLeft(gal) { return floorTo(gal, 1).toFixed(1); }

const rnd = {
  gph:  x => ceilTo(x, 1),    // fuel flow: UP to the nearest tenth
  fuel: x => ceilTo(x, 0),    // trip fuel: UP to the nearest whole gallon
  tas:  x => Math.floor(x),   // true airspeed: DOWN to the nearest whole knot
  min:  x => ceilTo(x, 0)     // time: UP to the nearest whole minute
};

/* ── WIND TRIANGLE ── */

function wcaDeg(tcDeg, tasCruise, wdDeg, wsKt) {
  if (!wsKt || !tasCruise) return 0;
  const relRad = (wdDeg - tcDeg) * Math.PI / 180;
  const sinW = (wsKt / tasCruise) * Math.sin(relRad);
  if (Math.abs(sinW) > 1) return NaN;
  return Math.asin(sinW) * 180 / Math.PI;
}

// Returns NaN when the airplane would make no progress along the course.
function gsDeg(tcDeg, tasCruise, wdDeg, wsKt, wca) {
  if (!tasCruise) return NaN;
  if (!wsKt) return tasCruise;
  const rad = Math.PI / 180;
  // The square root below is never negative, so check the direction of travel first.
  const alongCourse = tasCruise * Math.cos(wca * rad) - wsKt * Math.cos((wdDeg - tcDeg) * rad);
  if (!(alongCourse > 1e-9)) return NaN;
  const angleRad = (tcDeg + wca - wdDeg) * rad;
  const val = tasCruise * tasCruise + wsKt * wsKt - 2 * tasCruise * wsKt * Math.cos(angleRad);
  return val > 0 ? Math.sqrt(val) : NaN;
}

function norm360(deg) { return ((deg % 360) + 360) % 360; }

function etdToMin(str) {
  if (!str || !/^\d{1,2}:\d{2}$/.test(str.trim())) return null;
  const [h, m] = str.split(':').map(Number);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

function minToUtc(totalMin) {
  const m = ((totalMin % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0') + 'Z';
}

function fmt3(deg) {
  if (isNaN(deg) || deg === null) return '—';
  return String(Math.round(norm360(deg))).padStart(3, '0') + '°';
}

function fmtWCA(deg) {
  if (isNaN(deg) || deg === null) return '—';
  const r = Math.round(deg * 10) / 10;
  return (r >= 0 ? '+' : '') + r.toFixed(1) + '°';
}

// Time needed: up to the whole minute.
function fmtETE(min) {
  if (isNaN(min) || min === null || min < 0) return '—';
  const t = ceilTo(min);
  const h = Math.floor(t / 60);
  const m = t % 60;
  return h > 0 ? h + ':' + String(m).padStart(2, '0') : m + ' min';
}

function hhmm(wholeMin) {
  return Math.floor(wholeMin / 60) + ':' + String(wholeMin % 60).padStart(2, '0');
}
function fmtTimeNeeded(min) {
  return isNaN(min) || min === null || min < 0 ? '—' : hhmm(ceilTo(min));
}
function fmtTimeLeft(min) {
  return isNaN(min) || min === null || min < 0 ? '—' : hhmm(floorTo(min));
}

/* ── LEGS: BLANK, COMPLETE, OR INCOMPLETE ── */

function isEmpty(v) { return v === undefined || v === null || String(v).trim() === ''; }

// New rows start with values the page filled in (leg._auto). A row is blank only while every
// field is empty or still holds that value. A row saved before _auto existed is blank only if
// nothing but the profile defaults are in it.
function isBlankLeg(leg) {
  if (leg._pohRow) return false;
  if (!['fix', 'tc', 'dist', 'navFreq', 'navId', 'ate', 'ata'].every(f => isEmpty(leg[f]))) return false;
  return ['alt', 'wd', 'ws', 'tas', 'varDeg', 'dev', 'gph'].every(f => isEmpty(leg[f]) ||
    (leg._auto ? leg[f] === leg._auto[f] : ['tas', 'varDeg', 'dev', 'gph'].includes(f)));
}

// What stops this leg from being computed, or null if nothing does.
function legProblem(leg) {
  const tc = parseFloat(leg.tc), tas = parseFloat(leg.tas), wd = parseFloat(leg.wd), ws = parseFloat(leg.ws);
  const missing = [];
  if (leg._pohRow) {
    if (!(leg._pohFuel >= 0)) missing.push('POH fuel');
    if (leg._pohTime !== undefined && !(parseFloat(leg.dist) > 0)) missing.push('distance');
  } else {
    if (isNaN(tc)) missing.push('true course');
    if (!(tas > 0)) missing.push('true airspeed (TAS)');
    if (!(parseFloat(leg.dist) > 0)) missing.push('distance');
    if (!(parseFloat(leg.gph) > 0)) missing.push('fuel flow (GPH)');
  }
  // Both blank means no wind was entered, which is calm. One without the other is not calm.
  const windMissing = ws < 0 || (isNaN(ws) && !isNaN(wd)) ? 'wind speed' : ws > 0 && isNaN(wd) ? 'wind direction' : null;
  if (windMissing) missing.push(windMissing);

  let wind = null;
  if (!windMissing && ws > 0 && !isNaN(tc) && tas > 0) {
    const wca = wcaDeg(tc, tas, wd, ws);
    if (isNaN(wca)) wind = 'the wind is too strong to hold this course';
    else if (isNaN(gsDeg(tc, tas, wd, ws, wca))) wind = 'the wind gives a ground speed of zero or less';
  }
  if (!missing.length && !wind) return null;
  return {
    windUnusable: !!(windMissing || wind),
    text: [missing.length ? 'missing ' + missing.join(', ') : '', wind || ''].filter(Boolean).join('; ')
  };
}

function legName(leg, i) {
  return 'Leg ' + (i + 1) + (isEmpty(leg.fix) ? '' : ' (' + String(leg.fix).trim() + ')');
}

/* ── COMPUTE ── */

function computeAll(state) {
  const meta = state.meta;
  const etdMin = etdToMin(meta.etdUtc);
  const fuelOb = parseFloat(meta.fuelOb);
  let cumEte = 0, totDist = 0, totFuel = 0, started = 0;
  let distKnown = true;
  const problems = [];

  const results = state.legs.map((leg, i) => {
    const none = {
      id: leg.id, blank: true, problem: null, wca: NaN, th: NaN, mh: NaN, ch: NaN, mc: NaN, gs: NaN, eteMin: NaN, eteRaw: NaN,
      etaStr: '—', legFuel: NaN, fuelRem: NaN, gsAct: NaN, remTimeMin: NaN, cumDistAfter: NaN, distRem: NaN
    };
    if (isBlankLeg(leg)) return none;
    started++;

    const tc  = parseFloat(leg.tc);
    const wd  = parseFloat(leg.wd);
    const ws  = parseFloat(leg.ws) || 0;
    const tas = parseFloat(leg.tas);
    const vrg = parseFloat(leg.varDeg) || 0;
    const dev = parseFloat(leg.dev) || 0;
    const dst = parseFloat(leg.dist);
    const gph = parseFloat(leg.gph);
    const hasDst = dst > 0;

    const problem = legProblem(leg);
    if (problem) problems.push({ index: i, name: legName(leg, i), text: problem.text });

    let wca = NaN, th = NaN, mh = NaN, ch = NaN, gs = NaN, eteMin = NaN, eteRaw = NaN, legFuel = NaN;
    if (!isNaN(tc) && tas > 0 && !(problem && problem.windUnusable)) {
      wca = ws > 0 ? wcaDeg(tc, tas, wd, ws) : 0;
      th  = norm360(tc + wca);
      mh  = norm360(th + vrg);
      ch  = norm360(mh + dev);
      gs  = gsDeg(tc, tas, wd, ws, wca);
      if (hasDst) {
        eteRaw = (dst / gs) * 60;
        eteMin = rnd.min(eteRaw);   // round each leg's time up to the whole minute
      }
    }

    // POH rows carry time and fuel from the tables
    if (leg._pohRow) {
      eteMin = eteRaw = leg._pohTime !== undefined ? leg._pohTime : NaN;
      if (!problem) legFuel = leg._pohFuel;
    } else if (!problem) {
      legFuel = (eteMin / 60) * gph;
    }

    if (!isNaN(eteMin)) cumEte += eteMin;
    if (!isNaN(legFuel)) totFuel += legFuel;
    if (hasDst) totDist += dst;
    else if (!leg._pohRow || leg._pohTime !== undefined) distKnown = false;

    // Once a leg can't be computed, nothing that adds up through it is known.
    const known = problems.length === 0;
    const fuelRem = known ? fuelOb - totFuel : NaN;

    // Actual ground speed from in-flight ATE: GS = Dist ÷ (ATE/60)
    const ateMin = parseFloat(leg.ate);
    return Object.assign(none, {
      blank: false, problem, wca, th, mh, ch, gs, eteMin, eteRaw, legFuel, fuelRem,
      mc: isNaN(tc) || isEmpty(leg.varDeg) ? NaN : norm360(tc + vrg),
      etaStr: known && !isNaN(eteMin) && etdMin !== null ? minToUtc(etdMin + cumEte) : '—',
      gsAct: ateMin > 0 && hasDst ? dst / (ateMin / 60) : NaN,
      remTimeMin: gph > 0 ? (fuelRem / gph) * 60 : NaN,
      cumDistAfter: totDist
    });
  });

  results.forEach(r => {
    if (!r.blank && distKnown && totDist > 0) r.distRem = Math.max(0, totDist - r.cumDistAfter);
  });

  const incomplete = problems.length > 0;
  const defaultGph = parseFloat(meta.defaultGph);
  const reserveGal = defaultGph > 0 ? (parseFloat(meta.reserveMin) / 60) * defaultGph : NaN;
  const fuelRemFinal = incomplete ? NaN : fuelOb - totFuel;

  // Why there is no reserve verdict, or null when there is one.
  const noVerdict = incomplete ? 'No verdict: nav log incomplete'
    : !(totFuel > 0) ? 'No legs yet'
    : isNaN(fuelOb) ? 'No verdict: enter fuel on board'
    : isNaN(reserveGal) ? 'No verdict: enter a default GPH'
    : null;

  return {
    legs: results, problems, incomplete, started, noVerdict,
    totDist, totFuel, totEte: cumEte,
    fuelRemFinal, reserveGal,
    meetsReserve: noVerdict === null && fuelRemFinal >= reserveGal - 1e-9,
    etaFinal: (!incomplete && etdMin !== null && cumEte > 0) ? minToUtc(etdMin + cumEte) : '—'
  };
}

/* ── VFR CRUISING ALTITUDE (14 CFR 91.159) ──
   The rule uses magnetic COURSE (true course plus variation), not heading. */

function vfrAltitudeMsg(altFt, magCourse) {
  if (isNaN(altFt) || altFt < 3000 || isNaN(magCourse)) return null;
  const east = norm360(magCourse) < 180;
  const legal = [];
  for (let a = east ? 3500 : 4500; a < 18000; a += 2000) legal.push(a);
  if (legal.includes(altFt)) return null;

  const under = legal.filter(a => a < altFt).pop();
  const over  = legal.find(a => a > altFt);
  const ft = n => n.toLocaleString('en-US') + ' ft';
  return `Magnetic course ${Number(norm360(magCourse).toFixed(1))}° is ${east ? 'eastbound (0° to 179°): odd' : 'westbound (180° to 359°): even'}` +
    ` thousands + 500 ft, such as ${[under, over].filter(Boolean).map(ft).join(' or ')}, required` +
    ` more than 3,000 ft above the surface; altitude is MSL (14 CFR §91.159). This leg has ${ft(altFt)}.` +
    (altFt >= 18000 ? ' That rule covers altitudes below 18,000 ft MSL.' : '');
}

/* ── CHECKING A LOADED FILE OR SAVED DATA ──
   Builds a clean nav log from known keys only, with new row ids. Throws, with a message for the
   pilot, if anything has the wrong type. The caller keeps its current nav log until this returns. */

const NUMBER_META = ['fuelOb', 'reserveMin', 'defaultTas', 'defaultGph', 'defaultVar', 'climbFpm', 'descentFpm', 'cruiseAlt',
  'depElev', 'destElev', 'depTpa', 'arrTpa', 'divHdg', 'divDist', 'divGs'];
const NUMBER_LEG = ['alt', 'tc', 'wd', 'ws', 'tas', 'varDeg', 'dev', 'dist', 'gph', 'ate'];
const TEXT_LEG = ['fix', 'navFreq', 'navId', 'ata'];
const MAX_LEGS = 200;

function cleanNavlog(data, defaultMeta, makeId) {
  const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const fail = why => { throw new Error(why); };
  const number = (v, what) => {
    if (v === undefined || v === null || v === '') return '';
    return typeof v === 'number' && Number.isFinite(v) ? v : fail(`${what} must be a number.`);
  };
  const needNumber = (v, what) => (number(v, what) === '' ? fail(`${what} is missing.`) : v);
  const words = (v, what) => {
    if (v === undefined || v === null) return '';
    return typeof v === 'string' ? v : fail(`${what} must be text.`);
  };

  if (!isObject(data)) fail('It is not a nav log.');
  if (data.version !== undefined && data.version !== 1) fail('It was made by a different version of the Nav Log.');
  if (!Array.isArray(data.legs)) fail('It has no list of legs.');
  if (data.legs.length > MAX_LEGS) fail(`It has more than ${MAX_LEGS} legs.`);
  if (data.meta !== undefined && !isObject(data.meta)) fail('Its flight profile is not readable.');

  const src = data.meta || {};
  const meta = {};
  for (const key of Object.keys(defaultMeta)) {
    const has = Object.prototype.hasOwnProperty.call(src, key);
    // Fuel on board is never assumed: a file without it loads with the field blank.
    if (!has) meta[key] = key === 'fuelOb' ? '' : defaultMeta[key];
    else meta[key] = NUMBER_META.includes(key) ? number(src[key], `Profile field "${key}"`) : words(src[key], `Profile field "${key}"`);
  }
  if (meta.reserveMin !== 30 && meta.reserveMin !== 45) fail('The reserve must be 30 or 45 minutes.');

  const wind = (w, what) => {
    if (!isObject(w)) fail(`${what} is not readable.`);
    return { dir: needNumber(w.dir, what), spd: needNumber(w.spd, what), calm: w.calm === true };
  };

  const legs = data.legs.map((leg, i) => {
    const at = `Leg ${i + 1}`;
    if (!isObject(leg)) fail(`${at} is not readable.`);
    const out = { id: makeId() };
    for (const f of TEXT_LEG) out[f] = words(leg[f], `${at} field "${f}"`);
    for (const f of NUMBER_LEG) out[f] = number(leg[f], `${at} field "${f}"`);
    if (leg._auto !== undefined) {
      if (!isObject(leg._auto)) fail(`${at} is not readable.`);
      out._auto = {};
      for (const f of ['alt', 'wd', 'ws', 'tas', 'varDeg', 'dev', 'gph']) out._auto[f] = number(leg._auto[f], `${at} field "${f}"`);
    }
    if (leg._pohRow === true) {
      out._pohRow = true;
      if (leg._descentRow === true) out._descentRow = true;
      out._pohFuel = needNumber(leg._pohFuel, `${at} POH fuel`);
      if (leg._pohTime !== undefined) out._pohTime = needNumber(leg._pohTime, `${at} POH time`);
      if (out._pohFuel < 0 || out._pohTime < 0) fail(`${at} has a negative POH fuel or time.`);
    }
    const wi = leg._windInterp;
    if (wi !== undefined && wi !== null) {
      const what = `${at} winds aloft source`;
      if (!isObject(wi) || !['exact', 'below', 'above', 'lerp'].includes(wi.kind)) fail(`${what} is not readable.`);
      out._windInterp = { station: words(wi.station, what), valid: words(wi.valid, what), kind: wi.kind, alt: needNumber(wi.alt, what), result: wind(wi.result, what) };
      if (wi.kind === 'lerp') {
        Object.assign(out._windInterp, { lo: needNumber(wi.lo, what), hi: needNumber(wi.hi, what), frac: needNumber(wi.frac, what), wLo: wind(wi.wLo, what), wHi: wind(wi.wHi, what) });
      } else {
        out._windInterp.level = needNumber(wi.level, what);
      }
    }
    return out;
  });

  // Which zero-by-default boxes the pilot typed in. Files from before this was tracked have no list.
  if (data.entered !== undefined && !Array.isArray(data.entered)) fail('Its list of entered boxes is not readable.');
  const entered = (data.entered || []).filter(key => Object.prototype.hasOwnProperty.call(defaultMeta, key) && defaultMeta[key] === 0);

  return { version: 1, meta, entered: [...new Set(entered)], legs };
}

/* ── WINDS ALOFT PARSERS ──
   Each returns null if the format doesn't match, { error } if it matches but can't be trusted, or
   { stations, altLevels, validStr }. stations[id][level] is { dir, spd, calm } or, for a group that
   could not be read, { unreadable: why, raw }. An unreadable group is never applied. */

const FD_HEADER = /^\s*FT\s+\d{3,5}/;

function columnsOf(line) {
  return [...line.matchAll(/\S+/g)].map(m => ({ text: m[0], end: m.index + m[0].length }));
}

function waParseFBText(text) {
  // Raw NWS files start each row with a control character. It is not part of the columns.
  const lines = text.replace(/[\x00-\x08\x0b-\x1f]/g, '').split('\n');

  const validLine = lines.find(l => /VALID/i.test(l));
  const headers = lines.filter(l => FD_HEADER.test(l));
  if (headers.length === 0) return null;
  if (headers.length > 1) {
    return { error: 'This paste has more than one winds table. Each table can have its own levels and valid time, so paste one table at a time.' };
  }

  const headerIdx = lines.indexOf(headers[0]);
  const levels = columnsOf(lines[headerIdx]).filter(c => /^\d{3,5}$/.test(c.text)).map(c => ({ alt: parseInt(c.text, 10), end: c.end }));
  const altLevels = levels.map(l => l.alt);

  const stations = {};
  for (const line of lines.slice(headerIdx + 1)) {
    const idMatch = line.match(/^([A-Z]{3,4})\s/);
    if (!idMatch) continue;
    const id = idMatch[1];
    const groups = columnsOf(line).slice(1);
    if (groups.length === 0) continue;

    let windMap = {};
    const wholeRow = why => { windMap = {}; for (const a of altLevels) windMap[a] = { unreadable: why, raw: line.trim() }; };

    if (stations[id]) {
      wholeRow('this station is listed twice');
    } else if (groups.length > levels.length) {
      wholeRow('the row has more groups than the header has levels');
    } else if (groups.length === levels.length) {
      groups.forEach((g, i) => { windMap[altLevels[i]] = waParseFDGroup(g.text, altLevels[i], i === 0 && g.end + 3 === levels[i].end); });
    } else {
      // A short row. Every group must sit exactly under its level, and the row must still have the
      // wide gap that a blank column leaves. Without that gap the spacing was probably lost in the copy.
      // Groups end under the level. One printed without its temperature ends 3 characters early.
      const placed = groups.map(g => levels.find(l => l.end === g.end || (g.text.length === 4 && l.end === g.end + 3)));
      if (line.includes('\t') || !/\S {2,}\S/.test(line) || placed.some(l => !l)) {
        wholeRow('the row is missing groups and its columns do not line up with the header');
      } else {
        groups.forEach((g, i) => { windMap[placed[i].alt] = waParseFDGroup(g.text, placed[i].alt, i === 0); });
        // Levels below the first group are below or near the ground. A gap above it is a missing group.
        for (const l of levels) if (l.end > placed[0].end && !windMap[l.alt]) windMap[l.alt] = { unreadable: 'no group is printed for this level', raw: '' };
      }
    }
    stations[id] = windMap;
  }

  return { stations, validStr: validLine ? validLine.trim() : '', altLevels, fetchedAt: Date.now() };
}

// One FB wind group at a known level: DDSS, DDSS+TT, or DDSSTT above 24,000 ft.
// DD is tens of degrees: 01 to 36, or 51 to 86 for 100 kt or more (subtract 50, add 100 kt).
// 9900 is light and variable. Any other direction code is unreadable.
// A group above 3,000 ft may have no temperature only when it is the lowest group in its row and sits
// clearly under its level: "Temperature forecasts are not issued for altitudes within 2,500 ft of a
// location's elevation" (FAA-H-8083-28B 27.2.1.1). No station is high enough for that above 12,000 ft.
function waParseFDGroup(token, level, lowestInColumn = false) {
  const bad = why => ({ unreadable: why, raw: token });
  const m = /^(\d{2})(\d{2})([+-]?\d{2})?$/.exec(token);
  if (!m) return bad('not a winds aloft group');
  const code = parseInt(m[1], 10);
  const speed = parseInt(m[2], 10);

  if (!m[3] && level > 3000 && !(lowestInColumn && level <= 12000)) return bad('it has no temperature, and it is not clearly the lowest group in its row');
  if (m[3] && level <= 3000) return bad('it has a temperature, and groups at 3,000 ft and lower do not');
  if (m[3] && !/[+-]/.test(m[3]) && level <= 24000) return bad('its temperature has no sign');

  if (code === 99 && speed === 0) return { dir: 0, spd: 0, calm: true };
  if (code >= 1 && code <= 36) return { dir: code * 10, spd: speed };
  if (code >= 51 && code <= 86) return { dir: (code - 50) * 10, spd: speed + 100 };
  return bad(`${m[1]} is not a wind direction code`);
}

// A wind written out, like 268° 17kts.
const WRITTEN_WIND = /(\d+)[°˚°]?\s+(\d+)\s*kts/i;
function waWrittenWind(match) {
  const dir = parseInt(match[1], 10), spd = parseInt(match[2], 10);
  if (dir > 360) return { unreadable: 'the direction is over 360°', raw: match[0] };
  if (spd > 300) return { unreadable: 'the speed is over 300 kt', raw: match[0] };
  return { dir, spd };
}

/* ── ForeFlight winds aloft ──
   ForeFlight copies its route winds table as three sections:
     1. Waypoint names (one per line), the same IDs the user planned with
     2. Altitudes: MSL integers mixed with AGL references like "-4000 FT" or "Filed"
     3. Wind rows, one per waypoint, cells separated by 2+ spaces, like "268° 17kts 28°C" */
function waParseForeflight(text) {
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(l => l);
  if (!WRITTEN_WIND.test(text)) return null;

  const waypoints = [], altLevels = [], windRows = [];
  let phase = 'waypoints';
  const cellsOf = line => line.split(/\t+|\s{2,}/).filter(c => c.trim());
  for (const line of lines) {
    if (phase === 'waypoints') {
      if (/^\d+$/.test(line)) { phase = 'altitudes'; altLevels.push(parseInt(line, 10)); }
      else waypoints.push(line);
    } else if (phase === 'altitudes') {
      if (/^\d+$/.test(line)) altLevels.push(parseInt(line, 10));
      else if (WRITTEN_WIND.test(line)) { phase = 'winds'; windRows.push(cellsOf(line)); }
      // Skip AGL reference lines ("-4000 FT", "Filed", etc.)
    } else if (WRITTEN_WIND.test(line)) {
      windRows.push(cellsOf(line));
    }
  }
  if (altLevels.length === 0 || windRows.length === 0) return null;
  if (windRows.length !== waypoints.length) {
    return { error: `This paste has ${waypoints.length} waypoints and ${windRows.length} wind rows, so the rows can't be matched to waypoints.` };
  }

  const stations = {};
  windRows.forEach((cells, wi) => {
    const windMap = {};
    altLevels.forEach((alt, ci) => {
      const m = cells[ci] && cells[ci].match(WRITTEN_WIND);
      windMap[alt] = cells.length < altLevels.length ? { unreadable: 'the row has fewer winds than there are altitudes', raw: cells.join('  ') }
        : m ? waWrittenWind(m) : { unreadable: 'no wind was found', raw: cells[ci] };
    });
    const key = waypoints[wi].toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!key) return;
    stations[key] = windMap;
    // Also store K-stripped variant so KDAB → DAB lookup works either direction
    if (key.length === 4 && key[0] === 'K') stations[key.slice(1)] = windMap;
  });

  if (Object.keys(stations).length === 0) return null;
  return { stations, validStr: '', altLevels, fetchedAt: Date.now() };
}

/* ── Inline winds ──
   One line per waypoint: "KDAB 276° 18kts 21°C". There is no altitude, so the wind is stored under
   level 0 and used at any leg altitude. */
function waParseInline(text) {
  const stations = {};
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const m = line.trim().match(/^([A-Z][A-Z0-9]{1,5})\s+(.*)$/i);
    const w = m && m[2].match(new RegExp('^' + WRITTEN_WIND.source, 'i'));
    if (!w) continue;
    const id = m[1].toUpperCase();
    stations[id] = { 0: waWrittenWind(w) };
    if (id.length === 4 && id[0] === 'K') stations[id.slice(1)] = stations[id];
  }
  if (Object.keys(stations).length === 0) return null;
  return { stations, validStr: '', altLevels: [0], _inline: true, fetchedAt: Date.now() };
}

/* ── Altitude interpolation ──
   Returns { wind, interp } where interp says how the value was derived, { unreadable, raw, level } if
   a level it needs could not be read, or null if there is no data. An unreadable level is never
   replaced by its neighbor. */
function waGetWindDetail(windMap, targetAlt, altLevels) {
  const avail = altLevels.filter(a => windMap[a]).sort((a, b) => a - b);
  if (avail.length === 0) return null;
  const lowest = avail[0], highest = avail[avail.length - 1];

  let kind, need;
  if (windMap[targetAlt])        { kind = 'exact'; need = [targetAlt]; }
  else if (targetAlt < lowest)   { kind = 'below'; need = [lowest]; }
  else if (targetAlt > highest)  { kind = 'above'; need = [highest]; }
  else { kind = 'lerp'; need = [avail.filter(a => a < targetAlt).pop(), avail.find(a => a > targetAlt)]; }

  const badLevel = need.find(a => windMap[a].unreadable);
  if (badLevel !== undefined) return Object.assign({ level: badLevel }, windMap[badLevel]);

  if (kind !== 'lerp') return { wind: windMap[need[0]], interp: { kind, alt: targetAlt, level: need[0] } };
  const [lo, hi] = need;
  const frac = (targetAlt - lo) / (hi - lo);
  return { wind: waInterpWind(windMap[lo], windMap[hi], frac), interp: { kind, alt: targetAlt, lo, hi, frac, wLo: windMap[lo], wHi: windMap[hi] } };
}

// Uses u/v components, so 350° to 010° goes through north.
function waInterpWind(w1, w2, frac) {
  const spd1 = (w1.calm || !w1.spd) ? 0 : w1.spd;
  const spd2 = (w2.calm || !w2.spd) ? 0 : w2.spd;
  const r1 = (w1.dir || 0) * Math.PI / 180;
  const r2 = (w2.dir || 0) * Math.PI / 180;
  // Meteorological convention: wind FROM, so component = -speed × sin/cos
  const u1 = -spd1 * Math.sin(r1); const v1 = -spd1 * Math.cos(r1);
  const u2 = -spd2 * Math.sin(r2); const v2 = -spd2 * Math.cos(r2);
  const u = u1 + (u2 - u1) * frac;
  const v = v1 + (v2 - v1) * frac;
  const spd = Math.sqrt(u * u + v * v);
  if (spd < 0.5) return { dir: 0, spd: 0, calm: true };
  let dir = Math.atan2(-u, -v) * 180 / Math.PI;
  if (dir < 0) dir += 360;
  // Round direction to nearest 10°
  return { dir: Math.round(dir / 10) * 10, spd: Math.round(spd) };
}

function waResolveStation(fixName, stations) {
  if (!fixName) return null;
  const up = fixName.toUpperCase().trim().replace(/[^A-Z0-9]/g, '');
  if (stations[up]) return up;
  // Strip leading K from 4-char ICAO IDs (KDAB → DAB)
  if (up.length === 4 && up[0] === 'K' && stations[up.slice(1)]) return up.slice(1);
  return null;
}
