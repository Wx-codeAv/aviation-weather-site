/* ============================================================
   CrosswindWx: navlog-math.js
   The Nav Log's math and winds aloft parsers, moved out of
   pages/navlog.html so tests can load them. No page access.
   Math references: FAA-H-8083-25C Chapter 16.

   Variation here is signed the Nav Log way: West is positive (add),
   East is negative (subtract). That is the opposite sign from
   js/wind-math.js, where East is positive.
   ============================================================ */

/* ── ROUNDING CONVENTIONS (PHAK Ch. 16 / common E6B practice) ── */
const rnd = {
  temp:  x => Math.round(x),          // temperature → nearest whole degree
  gph:   x => Math.ceil(x * 10) / 10, // fuel flow → UP to nearest tenth
  fuel:  x => Math.floor(x),          // fuel quantity → DOWN to nearest whole gal
  tas:   x => Math.floor(x),          // true airspeed → DOWN to nearest whole knot
  min:   x => Math.ceil(x)            // time → UP to nearest whole minute
};

function wcaDeg(tcDeg, tasCruise, wdDeg, wsKt) {
  if (!wsKt || !tasCruise) return 0;
  const relRad = (wdDeg - tcDeg) * Math.PI / 180;
  const sinW = (wsKt / tasCruise) * Math.sin(relRad);
  if (Math.abs(sinW) > 1) return NaN;
  return Math.asin(sinW) * 180 / Math.PI;
}

function gsDeg(tcDeg, tasCruise, wdDeg, wsKt, wca) {
  if (!tasCruise) return NaN;
  if (!wsKt) return tasCruise;
  const thDegVal = tcDeg + wca;
  const angleRad = (thDegVal - wdDeg) * Math.PI / 180;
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

function fmtETE(min) {
  if (isNaN(min) || min === null || min < 0) return '—';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? h + ':' + String(m).padStart(2, '0') : m + ' min';
}

// Always hh:mm (for endurance/time-on-board cards)
function fmtHM(min) {
  if (isNaN(min) || min === null || min < 0) return '—';
  const t = Math.round(min);
  const h = Math.floor(t / 60);
  const m = t % 60;
  return h + ':' + String(m).padStart(2, '0');
}

function computeAll(state) {
  const etdMin = etdToMin(state.meta.etdUtc);
  let cumEte = 0;
  let fuelRem = parseFloat(state.meta.fuelOb) || 0;
  let totDist = 0, totFuel = 0, cumDist = 0;

  const results = state.legs.map(leg => {
    const tc  = parseFloat(leg.tc);
    const wd  = parseFloat(leg.wd);
    const ws  = parseFloat(leg.ws) || 0;
    const tas = parseFloat(leg.tas);
    const vrg = parseFloat(leg.varDeg) || 0;
    const dev = parseFloat(leg.dev) || 0;
    const dst = parseFloat(leg.dist);
    const gph = parseFloat(leg.gph) || 0;

    const hasTC  = !isNaN(tc);
    const hasTAS = !isNaN(tas) && tas > 0;
    const hasWD  = !isNaN(wd);
    const hasDst = !isNaN(dst) && dst > 0;

    let wca = 0, th, mh, ch, gs = NaN, eteMin = NaN, eteRaw = NaN;
    let legFuel = NaN, etaStr = '—';

    if (hasTC && hasTAS) {
      wca = (hasWD) ? wcaDeg(tc, tas, wd, ws) : 0;
      th  = norm360(tc + (isNaN(wca) ? 0 : wca));
      mh  = norm360(th + vrg);
      ch  = norm360(mh + dev);

      if (!isNaN(wca) && hasWD) {
        gs = gsDeg(tc, tas, wd, ws, wca);
      } else if (!isNaN(wca)) {
        gs = tas;
      }

      if (!isNaN(gs) && gs > 0 && hasDst) {
        eteRaw = (dst / gs) * 60;
        eteMin = rnd.min(eteRaw);   // round each leg's time up to the whole minute
      }
    } else {
      th = mh = ch = NaN;
    }

    // POH climb row overrides: use table-derived time and fuel directly
    if (leg._pohTime !== undefined) { eteMin = leg._pohTime; eteRaw = leg._pohTime; }
    if (leg._pohFuel !== undefined) {
      legFuel = leg._pohFuel;
    } else if (!isNaN(eteMin) && gph > 0) {
      legFuel = (eteMin / 60) * gph;
    }

    if (!isNaN(eteMin)) {
      cumEte += eteMin;
      if (etdMin !== null) etaStr = minToUtc(etdMin + cumEte);
    }

    const fuelRemBefore = fuelRem;
    if (!isNaN(legFuel)) {
      fuelRem -= legFuel;
    }

    if (!isNaN(dst)) { totDist += dst; cumDist += dst; }
    if (!isNaN(legFuel)) totFuel += legFuel;

    // Actual ground speed from in-flight ATE: GS = Dist ÷ (ATE/60)
    const ateMin = parseFloat(leg.ate);
    const gsAct = (!isNaN(ateMin) && ateMin > 0 && hasDst) ? (dst / (ateMin / 60)) : NaN;

    // Fuel on board remaining after this leg, expressed as time
    const remTimeMin = (gph > 0 && !isNaN(fuelRem)) ? (fuelRem / gph) * 60 : NaN;

    return {
      wca: isNaN(wca) ? NaN : wca, th, mh, ch, gs, eteMin, eteRaw, etaStr, legFuel, fuelRem,
      gsAct, remTimeMin, cumDistAfter: cumDist, id: leg.id
    };
  });

  // Distance remaining after each leg = total route distance − distance flown so far
  results.forEach(r => {
    r.distRem = totDist > 0 ? Math.max(0, totDist - r.cumDistAfter) : NaN;
  });

  const reserveGal = ((parseFloat(state.meta.fuelOb) || 0) > 0)
    ? ((parseFloat(state.meta.reserveMin) || 30) / 60) * (parseFloat(state.meta.defaultGph) || 8.5)
    : NaN;

  return {
    legs: results,
    totDist, totFuel, totEte: cumEte,
    fuelRemFinal: fuelRem,
    reserveGal,
    etaFinal: (etdMin !== null && cumEte > 0) ? minToUtc(etdMin + cumEte) : '—'
  };
}

function hemisphericRuleMsg(alt_ft, mh_deg) {
  if (!alt_ft || isNaN(alt_ft) || alt_ft < 3000) return null;
  const thou = Math.floor(alt_ft / 1000);
  const rem  = Math.round(alt_ft % 1000);
  const mh   = ((mh_deg % 360) + 360) % 360;
  const eastbound = mh < 180;

  if (rem !== 500) {
    return (eastbound ? 'Eastbound (MH 0–179°): odd' : 'Westbound (MH 180–359°): even') +
      ' thousands + 500 ft required more than 3,000 ft above the surface; altitude is MSL (14 CFR §91.159)';
  }
  if (eastbound && thou % 2 === 0) {
    return `Eastbound (MH ${Math.round(mh)}°): need odd thousands + 500 ft — e.g. ${thou + 1}500 ft, not ${alt_ft.toLocaleString()} ft (14 CFR §91.159)`;
  }
  if (!eastbound && thou % 2 === 1) {
    return `Westbound (MH ${Math.round(mh)}°): need even thousands + 500 ft — e.g. ${thou + 1}500 ft, not ${alt_ft.toLocaleString()} ft (14 CFR §91.159)`;
  }
  return null;
}

// Diagnostic helper — runs the same logic as waParseFBText but returns details on what it found
function waDiagnoseParse(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  let headerFound = false, altLevels = [], stationCount = 0;
  let headerIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    if (/^\s*FT\s+\d{3,5}/.test(lines[i])) {
      headerFound = true;
      headerIdx = i;
      const altRe = /(\d{4,5})/g; let m;
      while ((m = altRe.exec(lines[i])) !== null) altLevels.push(parseInt(m[1]));
      break;
    }
  }

  if (headerFound) {
    for (let i = headerIdx + 1; i < lines.length; i++) {
      if (lines[i].length >= 4 && /^[A-Z]{3,4}\b/.test(lines[i])) stationCount++;
    }
  }

  return { headerFound, altLevels, stationCount };
}

function waParseFBText(text) {
  const lines = text.replace(/\r/g, '').split('\n');

  // Extract VALID line (used for UI display)
  let validStr = '';
  for (const line of lines) {
    if (/VALID/i.test(line)) { validStr = line.trim(); break; }
  }

  // Find the header line: "FT  3000    6000   ..." (no leading whitespace in current API format)
  let headerLine = null, headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*FT\s+\d{3,5}/.test(lines[i])) {
      headerLine = lines[i];
      headerIdx = i;
      break;
    }
  }
  if (!headerLine) return null;

  // Extract ordered altitude levels from header
  const altLevels = [];
  const altRe = /(\d{4,5})/g;
  let m;
  while ((m = altRe.exec(headerLine)) !== null) altLevels.push(parseInt(m[1]));
  if (altLevels.length === 0) return null;

  // Parse station data lines
  // Strategy: split each line by whitespace; first token = station ID,
  // remaining tokens = wind groups. If fewer groups than altitude levels,
  // assume the LEFTMOST (lowest) altitude(s) are missing — common for
  // high-elevation stations that are above the 3,000 ft level.
  const stations = {};
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length < 4) continue;
    const idMatch = line.match(/^([A-Z]{3,4})\b/);
    if (!idMatch) continue;
    const id = idMatch[1];

    const tokens = line.trim().split(/\s+/).slice(1); // Remove station ID
    if (tokens.length === 0) continue;

    const windMap = {};
    const offset = altLevels.length - tokens.length; // How many left-side levels are absent
    for (let j = 0; j < tokens.length; j++) {
      const altIdx = j + offset;
      if (altIdx < 0 || altIdx >= altLevels.length) continue;
      const w = waParseFDGroup(tokens[j]);
      if (w) windMap[altLevels[altIdx]] = w;
    }

    if (Object.keys(windMap).length > 0) stations[id] = windMap;
  }

  return { stations, validStr, altLevels, fetchedAt: Date.now() };
}

// Parse one FD wind group: "DDSS" or "DDSS±TT"
// DD = direction in tens of degrees; SS = speed in knots
// High-wind encoding: if DD > 36 → dir = (DD-50)×10, spd = SS+100
// 9900 = calm/light and variable
function waParseFDGroup(token) {
  if (!token || token.length < 4) return null;
  const dd = parseInt(token.substring(0, 2));
  const ss = parseInt(token.substring(2, 4));
  if (isNaN(dd) || isNaN(ss)) return null;
  if (dd === 99) return { dir: 0, spd: 0, calm: true }; // 9900 = calm

  let dir, spd;
  if (dd > 36) {
    // High-wind encoding (speed ≥ 100 kt)
    dir = (dd - 50) * 10;
    spd = ss + 100;
  } else {
    dir = dd * 10;
    spd = ss;
  }
  if (dir < 0) dir += 360;
  if (dir === 0 && spd === 0) return { dir: 0, spd: 0, calm: true };
  return { dir, spd };
}

/* ── ForeFlight winds aloft parser ──
   ForeFlight copies its route winds table as three sections:
     1. Waypoint names (one per line) — same IDs the user planned with
     2. Altitudes — MSL integers (/^\d+$/) interleaved with AGL references like "-4000 FT" or "Filed"
     3. Wind data rows — one per waypoint, cells separated by 2+ spaces, format "268° 17kts 28°C"
*/
function waParseForeflight(text) {
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(l => l);

  const windRe = /(\d+)[°˚°]?\s+(\d+)\s*kts/i;
  if (!windRe.test(text)) return null;

  // Walk the lines in three phases: waypoints → altitudes → winds
  const waypoints = [], altLevels = [], windRows = [];
  let phase = 'waypoints';

  for (const line of lines) {
    if (phase === 'waypoints') {
      if (/^\d+$/.test(line)) {
        phase = 'altitudes';
        altLevels.push(parseInt(line, 10));
      } else {
        waypoints.push(line);
      }
    } else if (phase === 'altitudes') {
      if (/^\d+$/.test(line)) {
        altLevels.push(parseInt(line, 10));
      } else if (windRe.test(line)) {
        phase = 'winds';
        windRows.push(line.split(/\t+|\s{2,}/).filter(c => c.trim()));
      }
      // Skip AGL reference lines ("-4000 FT", "Filed", etc.)
    } else {
      if (windRe.test(line)) windRows.push(line.split(/\t+|\s{2,}/).filter(c => c.trim()));
    }
  }

  if (altLevels.length === 0 || windRows.length === 0) return null;

  const stations = {};
  for (let wi = 0; wi < windRows.length; wi++) {
    const wpName = waypoints[wi];
    if (!wpName) continue;

    const cells = windRows[wi];
    const windMap = {};
    for (let ci = 0; ci < cells.length && ci < altLevels.length; ci++) {
      const m = cells[ci].match(windRe);
      if (m) windMap[altLevels[ci]] = { dir: parseInt(m[1], 10), spd: parseInt(m[2], 10) };
    }

    if (Object.keys(windMap).length === 0) continue;

    // Store under alphanumeric-only uppercase key
    const key = wpName.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!key) continue;
    stations[key] = windMap;
    // Also store K-stripped variant so KDAB → DAB lookup works either direction
    if (key.length === 4 && key[0] === 'K') stations[key.slice(1)] = windMap;
  }

  if (Object.keys(stations).length === 0) return null;
  return { stations, validStr: '', altLevels, fetchedAt: Date.now() };
}

/* ── Inline winds parser ──
   Handles single-line-per-waypoint format: "KDAB 276° 18kts 21°C"
   No altitude section — each line is one waypoint + one wind reading.
   Wind is stored under the sentinel altitude 0; waGetWindAtAlt returns it
   for any requested altitude (because the target will always be ≥ 0).
*/
function waParseInline(text) {
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(l => l);
  const lineRe = /^([A-Z][A-Z0-9]{1,5})\s+(\d+)[°˚°]?\s+(\d+)\s*kts/i;

  const stations = {};
  for (const line of lines) {
    const m = line.match(lineRe);
    if (!m) continue;
    const id  = m[1].toUpperCase();
    const dir = parseInt(m[2], 10);
    const spd = parseInt(m[3], 10);
    stations[id] = { 0: { dir, spd } };
    if (id.length === 4 && id[0] === 'K') stations[id.slice(1)] = { 0: { dir, spd } };
  }

  if (Object.keys(stations).length === 0) return null;
  return { stations, validStr: '', altLevels: [0], _inline: true, fetchedAt: Date.now() };
}

function waGetWindAtAlt(windMap, targetAlt, altLevels) {
  const d = waGetWindDetail(windMap, targetAlt, altLevels);
  return d ? d.wind : null;
}

// Same lookup as waGetWindAtAlt, but also returns how the value was derived
// ({kind, ...}) so the per-leg show-work panel can display the interpolation math.
function waGetWindDetail(windMap, targetAlt, altLevels) {
  const avail = altLevels.filter(a => windMap[a]).sort((a, b) => a - b);
  if (avail.length === 0) return null;
  if (windMap[targetAlt]) {
    return { wind: windMap[targetAlt], interp: { kind: 'exact', alt: targetAlt, level: targetAlt } };
  }
  if (targetAlt <= avail[0]) {                                       // Below range — use lowest
    return { wind: windMap[avail[0]], interp: { kind: 'below', alt: targetAlt, level: avail[0] } };
  }
  if (targetAlt >= avail[avail.length - 1]) {                        // Above range — use highest
    const hiLv = avail[avail.length - 1];
    return { wind: windMap[hiLv], interp: { kind: 'above', alt: targetAlt, level: hiLv } };
  }
  const lo = avail.filter(a => a <= targetAlt).pop();
  const hi = avail.find(a => a > targetAlt);
  const frac = (targetAlt - lo) / (hi - lo);
  const wind = waInterpWind(windMap[lo], windMap[hi], frac);
  return { wind, interp: { kind: 'lerp', alt: targetAlt, lo, hi, frac, wLo: windMap[lo], wHi: windMap[hi] } };
}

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
