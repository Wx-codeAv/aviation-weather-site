/* ============================================================
   CrosswindWx — taf-decoder.js
   TAF parser and timeline renderer.
   Relies on metar-decoder.js being loaded first for:
   decodeWeather(), parseFraction(), deriveFlightCategory(),
   escHtml(), COVER_LABEL, WX_TYPE, WX_DESCRIPTOR
   ============================================================ */

// ── TAF group type metadata ───────────────────────────────────

const GROUP_META = {
  'BASE':       { label: 'Base forecast',    indent: false },
  'FM':         { label: 'From',             indent: false },
  'TEMPO':      { label: 'Temporarily',      indent: true  },
  'BECMG':      { label: 'Becoming',         indent: true  },
  'PROB30':     { label: '30% probability',  indent: true  },
  'PROB40':     { label: '40% probability',  indent: true  },
  'PROB30 TEMPO': { label: '30% prob · temporary', indent: true },
  'PROB40 TEMPO': { label: '40% prob · temporary', indent: true },
  'INTER':      { label: 'Intermittent',     indent: true  },
};

// ── Main TAF parser ──────────────────────────────────────────

function parseTaf(rawInput) {
  let raw = rawInput.trim().toUpperCase().replace(/\s+/g, ' ').replace(/=\s*$/, '');

  const tokens = raw.split(' ');

  // Merge two-token fractional vis: ["1", "1/2SM"] → ["1 1/2SM"]
  for (let j = 0; j < tokens.length - 1; j++) {
    if (/^\d+$/.test(tokens[j]) && /^\d+\/\d+SM$/.test(tokens[j + 1])) {
      tokens.splice(j, 2, tokens[j] + ' ' + tokens[j + 1]);
    }
  }

  // Navy TAFs end with an FN group (FN20003). No primary source for its meaning was found, so it is
  // shown as not decoded. As the very last token nothing can follow it, so it cannot be hiding a
  // condition and it must not hold back a flight category.
  let fnGroup = null;
  if (tokens.length > 1 && /^FN\d{5}$/.test(tokens[tokens.length - 1])) fnGroup = tokens.pop();

  const result = {
    raw,
    notes: fnGroup ? [`FN group (not decoded): ${fnGroup}. It ends the TAF, so it does not change any forecast condition or flight category.`] : [],
    fnGroup,
    type: 'TAF',
    station: null,
    issueTime: null,
    validFrom: null,
    validTo: null,
    groups: []
  };

  let i = 0;

  // 1 ── Type: TAF [AMD|COR]
  if (tokens[i] === 'TAF') {
    i++;
    if (tokens[i] === 'AMD') { result.type = 'TAF AMD'; i++; }
    else if (tokens[i] === 'COR') { result.type = 'TAF COR'; i++; }
  }

  // 2 ── Station
  if (i < tokens.length && /^[A-Z]{4}$/.test(tokens[i])) {
    result.station = tokens[i++];
  }

  // 3 ── Issue time DDHHMMz
  if (i < tokens.length && /^\d{6}Z$/.test(tokens[i])) {
    const t = tokens[i++];
    result.issueTime = { raw: t, day: +t.slice(0,2), hour: +t.slice(2,4), min: +t.slice(4,6) };
  }

  // 4 ── Valid period DDHH/DDHH
  if (i < tokens.length && /^\d{4}\/\d{4}$/.test(tokens[i])) {
    const [f, t] = tokens[i++].split('/');
    result.validFrom = { day: +f.slice(0,2), hour: +f.slice(2,4) };
    result.validTo   = { day: +t.slice(0,2), hour: +t.slice(2,4) };
  }

  // 5 ── Find group boundaries then slice
  const BOUNDARY = /^(TEMPO|BECMG|PROB\d{2}|INTER|FM\d{6})$/;
  const starts = [i];
  for (let j = i + 1; j < tokens.length; j++) {
    if (BOUNDARY.test(tokens[j])) {
      // PROB can be followed by TEMPO — keep them together
      if (/^PROB\d{2}$/.test(tokens[j]) && tokens[j+1] === 'TEMPO') {
        starts.push(j);
        j++; // skip TEMPO — it will be consumed inside parseGroup
      } else {
        starts.push(j);
      }
    }
  }
  starts.push(tokens.length);

  for (let g = 0; g < starts.length - 1; g++) {
    const group = parseGroup(tokens.slice(starts[g], starts[g + 1]), g === 0);
    result.groups.push(group);
  }

  // 6 ── Fill in implied validTo for BASE and FM groups
  for (let g = 0; g < result.groups.length; g++) {
    const grp = result.groups[g];
    if (grp.type === 'BASE' || grp.type === 'FM') {
      // validTo = next FM's validFrom, or TAF validTo
      let next = result.validTo;
      for (let h = g + 1; h < result.groups.length; h++) {
        if (result.groups[h].type === 'FM') { next = result.groups[h].validFrom; break; }
      }
      grp.validTo = next;
    }
    if (grp.type === 'BASE') {
      grp.validFrom = result.validFrom;
    }
  }

  // 7 ── Work out each group's category, including what it inherits
  resolveTafGroups(result);

  return result;
}

// ── Time base ────────────────────────────────────────────────
// A TAF has no month, but it can't exceed 30 hours. When the valid period crosses a
// month end, the month length is the longest one that keeps it within that limit.
// Returns null when the period can't be real, so callers must not guess.

function tafTimeBase(parsed) {
  const from = parsed.validFrom, to = parsed.validTo;
  if (!from || !to) return null;
  const rawHours = t => t.day * 24 + t.hour + (t.min || 0) / 60;
  const start = rawHours(from);
  let monthLen = 0;
  if (to.day < from.day) {
    for (let m = 31; m >= 28 && !monthLen; m--) {
      const hours = rawHours(to) + m * 24 - start;
      if (hours > 0 && hours <= 30) monthLen = m;
    }
    if (!monthLen) return null;
  }
  const toHours = t => rawHours(t) + (monthLen && t.day < from.day ? monthLen * 24 : 0) - start;
  const dur = toHours(to);
  if (dur <= 0 || dur > 30) return null;
  const timeAt = h => {
    const total = Math.round((start + h) * 60);
    let day = Math.floor(total / 1440);
    if (monthLen && day > monthLen) day -= monthLen;
    return { day, hour: Math.floor(total / 60) % 24, min: total % 60 };
  };
  return { dur, monthLen, toHours, timeAt };
}

// ── Forecast state ───────────────────────────────────────────
// FM replaces the whole forecast, so it inherits nothing (NWSI 10-813 B2.9.2).
// BECMG, TEMPO, INTER and PROB groups list only what changes, and any element they
// don't restate carries over (AIM 7-1-29, NWSI 10-813 B2.9.3).

function tafStateFromGroup(group) {
  const cavok = !!(group.visibility && group.visibility.cavok);
  return {
    wind: group.wind,
    visibility: group.visibility,
    weather: group.nsw ? [] : group.weather,
    sky: group.sky,
    skyKnown: group.sky.length > 0 || cavok,
    windShears: group.windShears,
    unreadable: group.unreadable,
    unreadableCovers: group.unreadableCovers,
    windUnreadable: group.windUnreadable,
    gridWind: group.gridWind,
    hazards: group.hazards || []
  };
}

// The wind is unreadable, or might be: a token we couldn't read sat where the wind belongs.
function windInDoubt(x) {
  return !!(x.windUnreadable || (x.unreadableCovers || []).includes('wind'));
}

function mergeTafHazards(before, own) {
  const restated = new Set(own.map(h => h.kind));
  return [...before.filter(h => !restated.has(h.kind)), ...own];
}

function mergeTafGroup(state, group) {
  const cavok = !!(group.visibility && group.visibility.cavok);
  // An unreadable token could be anything, so it counts until visibility and sky are both restated.
  const clears = !!(group.visibility && (group.sky.length || cavok));
  const hides = el => (group.unreadableCovers || []).includes(el);
  return {
    // An unreadable wind never falls back to the wind before it. A later group that gives a
    // readable wind clears it.
    // A grid wind is a wind the group states, so it never falls back to the true wind before it.
    wind: (group.windUnreadable || group.gridWind || (!group.wind && windInDoubt(group))) ? null : (group.wind || state.wind),
    windUnreadable: group.windUnreadable || (group.wind || group.gridWind ? null : state.windUnreadable),
    gridWind: group.gridWind || (group.wind || group.windUnreadable ? null : state.gridWind),
    // FM replaces everything, so it never reaches this merge. A TEMPO, BECMG, or PROB group keeps the
    // icing and turbulence of the forecast it modifies, unless it states its own of that kind.
    hazards: mergeTafHazards(state.hazards || [], group.hazards || []),
    // An element the group's own unreadable token might be isn't inherited either, because the
    // earlier value may not apply. It shows as unreadable instead.
    visibility: group.visibility || (hides('visibility') ? null : state.visibility),
    weather: (group.nsw || cavok) ? [] : (group.weather.length ? group.weather : (hides('weather') ? [] : state.weather)),
    sky: cavok ? [] : (group.sky.length ? group.sky : (hides('sky') ? [] : state.sky)),
    skyKnown: group.sky.length > 0 || cavok || (hides('sky') ? false : state.skyKnown),
    // A group that gives any wind shear replaces the whole set, the way sky layers do.
    windShears: group.windShears.length ? group.windShears : state.windShears,
    unreadable: group.unreadable || (clears ? null : state.unreadable),
    // An element the group restates is no longer in doubt. Weather doesn't decide the flight
    // category, so an unread weather group stays in doubt even after visibility and sky are restated.
    unreadableCovers: [...new Set([...(group.unreadableCovers || []), ...(state.unreadableCovers || []).filter(el =>
      el === 'visibility' ? !group.visibility
        : el === 'sky' ? !(group.sky.length || cavok)
        : el === 'wind' ? !group.wind
        : !(group.weather.length || group.nsw || cavok))])]
  };
}

function tafStateIncomplete(state) {
  return visibilityInSM(state.visibility) === null || !state.skyKnown || state.sky.some(skyLayerUnknown);
}

// Null means the forecast doesn't say enough. Never report that as VFR. As with a METAR,
// a known ceiling below 500 ft or visibility below 1 SM settles LIFR on its own.
function tafCategory(state) {
  const floor = knownCategoryFloor(state.sky, state.visibility);
  return (!state.unreadable && !tafStateIncomplete(state)) || floor === 'LIFR' ? floor : null;
}

function withCategory(state) {
  return Object.assign({}, state, { category: tafCategory(state) });
}

function tafStateAtHours(parsed, base, T) {
  if (T < 0 || T >= base.dur) return null;
  let current = null, transitions = [], overlays = [];
  for (const g of parsed.groups) {
    if (g.type === 'BASE') {
      current = tafStateFromGroup(g);
    } else if (g.type === 'FM') {
      if (g.validFrom && base.toHours(g.validFrom) <= T) {
        current = tafStateFromGroup(g);
        transitions = [];
        overlays = [];
      }
    } else if (g.validFrom && g.validTo) {
      const s = base.toHours(g.validFrom), e = base.toHours(g.validTo);
      if (g.type === 'BECMG') {
        if (e <= T) current = mergeTafGroup(current, g);
        else if (s <= T) transitions.push(g);
      } else if (s <= T && T < e) {
        overlays.push(g);
      }
    }
  }
  if (!current) return null;
  const change = g => ({ type: g.type, group: g, state: withCategory(mergeTafGroup(current, g)) });
  return {
    prevailing: withCategory(current),
    transitions: transitions.map(change),
    overlays: overlays.map(change)
  };
}

// What the TAF says at a moment: the prevailing forecast, any BECMG still in its window
// (both states apply, since the change happens at an unspecified time inside it), and
// any TEMPO, INTER or PROB overlays, each built from prevailing rather than from each other.
function tafStateAt(parsed, time) {
  const base = tafTimeBase(parsed);
  return base ? tafStateAtHours(parsed, base, base.toHours(time)) : null;
}

// What the readable parts alone say. Unknowns can only make this worse.
function floorNote(state) {
  const floor = knownCategoryFloor(state.sky, state.visibility);
  if (floor === 'LIFR') return ` LIFR is shown because the ${lifrElement(state.sky, state.visibility)} it does state alone sets it.`;
  return floor === 'VFR' ? '' : ` What it does state is already ${floor}.`;
}

// An unreadable token could be anything, so only a certain LIFR survives it.
function categoryWithUnreadable(group, state) {
  if (!group.unreadable) return tafCategory(state);
  return knownCategoryFloor(state.sky, state.visibility) === 'LIFR' ? 'LIFR' : null;
}

// When the unreadable token sat where the wind belongs, the wind is shown as unreadable too.
function windDoubtNote(group) {
  return !group.windUnreadable && windInDoubt(group)
    ? ' Its wind is shown as unreadable too, because that token might be the wind.' : '';
}

function unknownEnding(group, state) {
  return categoryWithUnreadable(group, state) === 'LIFR'
    ? floorNote(state)
    : ` No flight category is shown for it.${floorNote(state)}`;
}

function resolveTafGroups(parsed) {
  parsed.warnings = [];
  const base = tafTimeBase(parsed);
  if (!base) {
    parsed.warnings.push('The valid period is missing or longer than 30 hours, so the timeline and change-group categories can\'t be worked out.');
  }
  const name = g => (GROUP_META[g.type] && GROUP_META[g.type].label) || g.type;

  for (const g of parsed.groups) {
    const noteWhen = g.validFrom && g.type !== 'BASE' ? ` at ${formatTafTime(g.validFrom)}` : '';
    for (const f of g.fused || []) parsed.notes.push(`In the ${name(g)} group${noteWhen}: ${fusedNote(f)}`);
    if (g.gridWind) parsed.notes.push(`In the ${name(g)} group${noteWhen}: ${g.gridWind.raw} is a grid wind, not referenced to true north. It is shown as written, not converted.`);
    if (g.wind && g.wind.directionMissing) parsed.notes.push(`In the ${name(g)} group${noteWhen}: ${g.wind.raw} has no wind direction, only a speed.`);
    // A wind we couldn't read doesn't change the category, so this is a warning of its own.
    if (g.windUnreadable && g.windUnreadable !== g.unreadable) {
      const when = g.validFrom && g.type !== 'BASE' ? ` at ${formatTafTime(g.validFrom)}` : '';
      parsed.warnings.push(`Couldn't read ${g.windUnreadable} in the ${name(g)} group${when} where wind belongs. Its wind is shown as unreadable, and the rest of the group was read.`);
    }
    if (g.type === 'BASE' || g.type === 'FM') {
      const own = tafStateFromGroup(g);
      g.flightCategory = categoryWithUnreadable(g, own);
      if (g.unreadable) {
        parsed.warnings.push(`Couldn't read ${g.unreadable} in the ${name(g)} group.${unknownEnding(g, own)}${windDoubtNote(g)}`);
      } else if (tafStateIncomplete(own)) {
        parsed.warnings.push(`The ${name(g)} group doesn't give a readable visibility and sky.${unknownEnding(g, own)}`);
      }
      if (base && g.type === 'FM') {
        const s = base.toHours(g.validFrom);
        if (s < 0 || s >= base.dur) parsed.warnings.push(`The ${name(g)} group at ${formatTafTime(g.validFrom)} is outside the valid period.`);
      }
      continue;
    }
    if (!base) continue;
    if (!g.validFrom || !g.validTo) {
      parsed.warnings.push(`A ${name(g)} group has no readable valid time, so no flight category is shown for it.`);
      continue;
    }
    const before = tafStateAtHours(parsed, base, base.toHours(g.validFrom));
    if (!before || base.toHours(g.validTo) > base.dur || base.toHours(g.validTo) <= base.toHours(g.validFrom)) {
      parsed.warnings.push(`The ${name(g)} group at ${formatTafTime(g.validFrom)} doesn't fit inside the valid period, so no flight category is shown for it.`);
      continue;
    }
    const merged = mergeTafGroup(before.prevailing, g);
    g.flightCategory = categoryWithUnreadable(g, merged);
    g.unreadableInherited = (merged.unreadableCovers || []).filter(el => !(g.unreadableCovers || []).includes(el));
    if (g.unreadable) {
      parsed.warnings.push(`Couldn't read ${g.unreadable} in the ${name(g)} group at ${formatTafTime(g.validFrom)}.${unknownEnding(g, merged)}${windDoubtNote(g)}`);
    } else if (tafStateIncomplete(merged)) {
      parsed.warnings.push(`The ${name(g)} group at ${formatTafTime(g.validFrom)} and the forecast before it don't give a readable visibility and sky.${unknownEnding(g, merged)}`);
    }
    const prior = before.prevailing;
    const cavok = !!(g.visibility && g.visibility.cavok);
    const hides = el => (g.unreadableCovers || []).includes(el);
    g.carriedOver = [
      !g.wind && !windInDoubt(g) && prior.wind && prior.wind.raw,
      !g.visibility && !hides('visibility') && prior.visibility && prior.visibility.raw,
      ...(!g.nsw && !cavok && !g.weather.length && !hides('weather') ? prior.weather.map(w => w.raw) : []),
      ...(!cavok && !g.sky.length && !hides('sky') ? prior.sky.map(l => l.raw) : []),
      ...(!g.windShears.length ? prior.windShears.map(ws => ws.raw) : []),
    ].filter(Boolean).join(' ');
  }
}

// ── Parse a single group's conditions ────────────────────────

// Reading stops at an unreadable token, so it and everything after it in the group was never
// read. Name the elements that might be hiding there, so "not stated" is only said when the
// group really leaves an element out. The token itself is the element it looks like. Each
// token after it is a weather group, a sky layer, or (if it is neither) could be either.
// Wind shear, the TX/TN temperature groups, and remarks are not conditions.
// Where free-text remarks begin at the end of a TAF (LAST NO AMDS AFT 0704 NEXT 0713, AMD LTD TO
// CLD VIS AND WIND, WND 300V030, AUTOMATED SENSOR METWATCH ...). Nothing after one is a condition.
const TAF_REMARK_START = /^(RMK|LAST|NEXT|NXT|AMD|AMDS|AUTOMATED|WSCONDS|WND|COR|NIL|CNL)$/;
// Groups that carry no visibility, weather, sky, or wind: wind shear, max and min temperature,
// military altimeter (QNH3023INS), and the 5xxxxx turbulence and 6xxxxx icing groups.
const FUSED_WIND_PREFIX = /^(?:\d{3}|VRB)\d{2,3}(?:G\d{2,3})?(?:KT|MPS|KMH)(?=.)/;
const TAF_QUIET_GROUP = /^(WS\d|TX|TN|QNH\d{3,4}(INS|NS)?$|[56]\d{5}$)/;

// Wind shear: WS###/dddssKT, height in hundreds of feet
const TAF_WIND_SHEAR = /^WS(\d{3})\/(\d{3})(\d{2,3})(KT|MPS)$/;
function readWindShear(tok) {
  const m = tok.match(TAF_WIND_SHEAR);
  return { raw: tok, altitude: +m[1] * 100, dir: +m[2], speed: +m[3], unit: m[4] };
}

function unreadableCovers(tokens, at, atWindPosition = false) {
  // The token is the element it looks like. One that looks like nothing could be any of them.
  const first = tokens[at];
  const covers = /^(FEW|SCT|BKN|OVC|VV)/.test(first) ? ['sky']
    : /SM$/.test(first) ? ['visibility']
    : ['visibility', 'weather', 'sky'];
  // A token where the wind belongs, which isn't a wind and isn't another element, might be the wind.
  if (atWindPosition) covers.push('wind');
  const remarksAt = tokens.findIndex((t, k) => k > at && TAF_REMARK_START.test(t));
  const tail = tokens.slice(at + 1, remarksAt === -1 ? undefined : remarksAt).filter(t => !TAF_QUIET_GROUP.test(t));
  for (const t of tail) {
    const weather = t === 'NSW' || decodeWeather(t) !== null;
    const sky = /^(SKC|CLR|NSC|NCD|VV|FEW|SCT|BKN|OVC)/.test(t);
    if (weather || !sky) covers.push('weather');
    if (sky || !weather) covers.push('sky');
  }
  return [...new Set(covers)];
}

// Military TAF turbulence (5BhhhtL) and icing (6IchhhtL) groups, from AFMAN 15-124 (28 Oct 2009)
// paragraphs 1.3.4.7 and 1.3.4.8 and Tables 1.4 to 1.7. Heights are hundreds of feet AGL, and the
// last digit is the layer thickness in thousands of feet (1 to 9). These are not NWS TAF groups.
const TAF_ICING_TYPE = {
  0: 'Trace icing', 1: 'Light icing (mixed)', 2: 'Light icing in cloud (rime)', 3: 'Light icing in precipitation (clear)',
  4: 'Moderate icing (mixed)', 5: 'Moderate icing in cloud (rime)', 6: 'Moderate icing in precipitation (clear)',
  7: 'Severe icing (mixed)', 8: 'Severe icing in cloud (rime)', 9: 'Severe icing in precipitation (clear)'
};
const TAF_TURB_TYPE = {
  0: 'No turbulence', 1: 'Light turbulence',
  2: 'Moderate turbulence in clear air, occasional', 3: 'Moderate turbulence in clear air, frequent',
  4: 'Moderate turbulence in cloud, occasional', 5: 'Moderate turbulence in cloud, frequent',
  6: 'Severe turbulence in clear air, occasional', 7: 'Severe turbulence in clear air, frequent',
  8: 'Severe turbulence in cloud, occasional', 9: 'Severe turbulence in cloud, frequent',
  X: 'Extreme turbulence'
};

function decodeTafHazard(tok) {
  const icing = tok[0] === '6';
  const m = icing ? tok.match(/^6([0-9])(\d{3})([1-9])$/) : tok.match(/^5([0-9X])(\d{3})([1-9])$/);
  const kind = icing ? 'icing' : 'turbulence';
  if (!m) return { kind, raw: tok, text: null, label: `${icing ? 'Icing' : 'Turbulence'} group (not decoded): ${tok}` };
  const type = (icing ? TAF_ICING_TYPE : TAF_TURB_TYPE)[m[1]];
  const hhh = +m[2], thick = +m[3] * 1000;
  let where;
  if (hhh === 999) where = `from 100,000 ft or more AGL`;
  else if (hhh === 0) where = `from below 100 ft up to about ${thick.toLocaleString('en-US')} ft AGL`;
  else where = `${(hhh * 100).toLocaleString('en-US')} to ${(hhh * 100 + thick).toLocaleString('en-US')} ft AGL`;
  return { kind, raw: tok, text: `${type}, ${where}`, label: `${tok}: ${type}, ${where}` };
}

function parseGroup(tokens, isBase) {
  const group = {
    type: isBase ? 'BASE' : '?',
    validFrom: null,
    validTo: null,
    wind: null,
    visibility: null,
    weather: [],
    sky: [],
    windShears: [],         // every wind shear group, in the order given
    nsw: false,
    flightCategory: null,   // set by resolveTafGroups, which knows what the group inherits
    carriedOver: '',
    unreadable: null,
    unreadableCovers: [],   // which "not stated" claims the unreadable token makes untrustworthy
    windUnreadable: null,   // wind-like tokens we couldn't read, joined. Wind stays null.
    gridWind: null,         // a grid-north wind (GRID30007KT). Wind stays null.
    hazards: [],            // military turbulence (5xxxxx) and icing (6xxxxx) groups
    fused: [],              // groups the report ran together that were split
    unparsed: []            // tokens left over after reading, which were never read
  };

  // Two groups run together with no space are split when each part is a complete group on its own.
  {
    const split = splitFusedTokens(tokens, 0, t => TAF_REMARK_START.test(t));
    tokens = split.tokens;
    group.fused = split.fused;
  }

  let i = 0;
  const tok0 = tokens[0];

  if (isBase) {
    group.type = 'BASE';
    // validFrom/validTo set by caller
  } else if (/^FM\d{6}$/.test(tok0)) {
    group.type = 'FM';
    const t = tok0.slice(2);
    group.validFrom = { day: +t.slice(0,2), hour: +t.slice(2,4), min: +t.slice(4,6) };
    i++;
  } else if (tok0 === 'TEMPO') {
    group.type = 'TEMPO';
    i++;
    if (/^\d{4}\/\d{4}$/.test(tokens[i])) {
      const [f, t] = tokens[i++].split('/');
      group.validFrom = { day: +f.slice(0,2), hour: +f.slice(2,4) };
      group.validTo   = { day: +t.slice(0,2), hour: +t.slice(2,4) };
    }
  } else if (tok0 === 'BECMG') {
    group.type = 'BECMG';
    i++;
    if (/^\d{4}\/\d{4}$/.test(tokens[i])) {
      const [f, t] = tokens[i++].split('/');
      group.validFrom = { day: +f.slice(0,2), hour: +f.slice(2,4) };
      group.validTo   = { day: +t.slice(0,2), hour: +t.slice(2,4) };
    }
  } else if (/^PROB(\d{2})$/.test(tok0)) {
    const prob = tok0.match(/^PROB(\d{2})$/)[1];
    i++;
    if (tokens[i] === 'TEMPO') {
      group.type = `PROB${prob} TEMPO`;
      i++;
    } else {
      group.type = `PROB${prob}`;
    }
    if (/^\d{4}\/\d{4}$/.test(tokens[i])) {
      const [f, t] = tokens[i++].split('/');
      group.validFrom = { day: +f.slice(0,2), hour: +f.slice(2,4) };
      group.validTo   = { day: +t.slice(0,2), hour: +t.slice(2,4) };
    }
  } else if (tok0 === 'INTER') {
    group.type = 'INTER';
    i++;
    if (/^\d{4}\/\d{4}$/.test(tokens[i])) {
      const [f, t] = tokens[i++].split('/');
      group.validFrom = { day: +f.slice(0,2), hour: +f.slice(2,4) };
      group.validTo   = { day: +t.slice(0,2), hour: +t.slice(2,4) };
    }
  }

  // A wind we can't read is taken out first, so it can't stop the visibility, weather, and sky
  // after it from being read, and so the group can't quietly inherit the wind it was meant to
  // change. That is any token ending like a wind that fails the wind pattern (wherever it sits),
  // or the first token after the header when it is neither a wind nor any other element.
  {
    const bad = [], keep = tokens.slice(0, i);
    for (let k = i; k < tokens.length; k++) {
      const t = tokens[k];
      const odd = WIND_NO_DIR.test(t) || GRID_WIND.test(t);   // read below when it sits in the wind position
      const atWind = k === i && !WIND_PATTERN.test(t) && !looksLikeNonWind(t);
      if (odd && k === i) {
        keep.push(t);
      } else if (FUSED_WIND_PREFIX.test(t) && !isGarbledWindToken(t)) {
        // A wind with something run on after it that did not split cleanly (17010KT-ZZZ). The part
        // after the wind could be a visibility, weather, or sky group, so the wind is unreadable and
        // the group gets no category, the same as in a METAR.
        bad.push(t);
        if (!group.unreadable) {
          group.unreadable = t;
          group.unreadableCovers = unreadableCovers(tokens, k, true);
        }
      } else if (odd || isGarbledWindToken(t) || isWindOutage(t) || (atWind && looksLikeWindToken(t))) {
        bad.push(t);
      } else if (atWind) {
        // Not a wind, not shaped like one, and not another element. It might be a garbled
        // visibility, weather, or sky, so the group has no category, and the rest is still read.
        group.unreadable = t;
        group.unreadableCovers = unreadableCovers(tokens, k, true);
      } else {
        keep.push(t);
      }
    }
    if (bad.length) group.windUnreadable = bad.join(' ');
    tokens = keep;
  }

  // ── Wind
  if (i < tokens.length && WIND_NO_DIR.test(tokens[i])) {
    group.wind = readNoDirWind(tokens[i]);
    i++;
  } else if (i < tokens.length && GRID_WIND.test(tokens[i])) {
    group.gridWind = readGridWind(tokens[i]);
    i++;
  } else if (i < tokens.length) {
    const wm = tokens[i].match(/^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS|KMH)$/);
    if (wm) {
      group.wind = {
        raw: tokens[i],
        dir: wm[1] === 'VRB' ? 'VRB' : +wm[1],
        speed: +wm[2],
        gust: wm[3] ? +wm[3] : null,
        unit: wm[4]
      };
      i++;
      if (i < tokens.length && /^\d{3}V\d{3}$/.test(tokens[i])) i++;
    }
  }

  // ── Wind shear right after the wind, the order Canadian TAFs use (16010KT WS005/19030KT P6SM)
  while (i < tokens.length && TAF_WIND_SHEAR.test(tokens[i])) {
    group.windShears.push(readWindShear(tokens[i]));
    i++;
  }

  // ── Visibility (P6SM is TAF-only; also standard SM / metric)
  if (i < tokens.length) {
    const tok = tokens[i];
    if (tok === 'CAVOK') {
      group.visibility = { raw: tok, value: 10, unit: 'km', cavok: true };
      i++;
    } else if (/^P\d+SM$/.test(tok)) {
      const val = parseFloat(tok.slice(1).replace('SM',''));
      group.visibility = { raw: tok, value: val, unit: 'SM', plus: true };
      i++;
    } else if (/^M?\d+SM$/.test(tok) || /^\d+\/\d+SM$/.test(tok) || /^M\d+\/\d+SM$/.test(tok) || /^\d+ \d+\/\d+SM$/.test(tok)) {
      const lessThan = tok.startsWith('M');
      const numPart = tok.replace(/^M/, '').replace('SM', '').trim();
      group.visibility = { raw: tok, value: parseFraction(numPart), unit: 'SM', lessThan };
      i++;
    } else if (/^\d{4}$/.test(tok)) {
      group.visibility = { raw: tok, value: +tok, unit: 'm' };
      i++;
    }
  }

  // ── Present weather (NSW = No Significant Weather)
  while (i < tokens.length) {
    if (tokens[i] === 'NSW') { group.nsw = true; i++; continue; }
    const decoded = decodeWeather(tokens[i]);
    if (decoded === null) break;
    group.weather.push({ raw: tokens[i], decoded });
    i++;
  }

  // ── Sky condition
  while (i < tokens.length) {
    const tok = tokens[i];
    if (/^(SKC|CLR|NSC|NCD)$/.test(tok)) {
      group.sky.push({ raw: tok, cover: tok, height: null, cb: null });
      i++;
    } else if (tok === 'VV///') {
      group.sky.push({ raw: tok, cover: 'VV', height: null, cb: null });
      i++;
    } else {
      const sm = tok.match(/^(FEW|SCT|BKN|OVC|VV)(\d{3})(CB|TCU)?$/);
      if (!sm) break;
      group.sky.push({ raw: tok, cover: sm[1], height: +sm[2] * 100, cb: sm[3] || null });
      i++;
    }
  }

  // Turbulence and icing groups can sit anywhere after the conditions. They never set the category.
  for (let k = i; k < tokens.length; k++) {
    if (TAF_REMARK_START.test(tokens[k])) break;
    if (/^[56]\d{5}$/.test(tokens[k])) group.hazards.push(decodeTafHazard(tokens[k]));
  }

  // A token shaped like sky or visibility that we couldn't read must not be skipped,
  // or the group would silently inherit the value it was trying to change.
  // Whatever is still left in the group was never read, and it might be a visibility, weather,
  // sky layer, or wind. So the group gets no category (unless a LIFR is already certain from
  // what was read). Only groups known to carry no conditions are skipped. An earlier unreadable
  // token in this group stays named, and its doubts stay too.
  {
    const left = [];
    for (let k = i; k < tokens.length; k++) {
      if (TAF_REMARK_START.test(tokens[k])) break;
      if (!TAF_QUIET_GROUP.test(tokens[k])) left.push(k);
    }
    group.unparsed = left.map(k => tokens[k]);
    if (left.length) {
      const covers = unreadableCovers(tokens, left[0]);
      // A readable wind that turned up late is still a wind we didn't read.
      if (!group.wind && left.some(k => WIND_PATTERN.test(tokens[k]))) covers.push('wind');
      group.unreadable = group.unreadable ? `${group.unreadable} ${tokens[left[0]]}` : tokens[left[0]];
      group.unreadableCovers = [...new Set([...group.unreadableCovers, ...covers])];
    }
  }

  // If a readable wind was found after it, the junk didn't hide the wind.
  if (group.wind) group.unreadableCovers = group.unreadableCovers.filter(el => el !== 'wind');

  // ── Wind shear: WS###/dddssKT (anywhere in remaining tokens)
  // One that looks like wind shear but can't be read is kept and shown as unreadable, not dropped.
  let inRemarks = false;
  for (let j = i; j < tokens.length; j++) {
    if (TAF_REMARK_START.test(tokens[j])) inRemarks = true;
    if (TAF_WIND_SHEAR.test(tokens[j])) group.windShears.push(readWindShear(tokens[j]));
    else if (!inRemarks && /^WS\d/.test(tokens[j])) group.windShears.push({ raw: tokens[j], unread: true });
  }

  return group;
}

// ── TAF Renderer ─────────────────────────────────────────────

// now is given for live weather, so a wrong device clock can't pick the wrong hour.
function renderTaf(parsed, now) {
  const output = document.getElementById('taf-output');
  if (!output) return;

  // Header
  const stationEl = document.getElementById('taf-station');
  const typeEl    = document.getElementById('taf-type-badge');
  const validEl   = document.getElementById('taf-valid');
  const issuedEl  = document.getElementById('taf-issued');

  if (stationEl) stationEl.textContent = parsed.station || '—';
  if (typeEl)    typeEl.textContent    = parsed.type || 'TAF';
  // Set both every time. Leaving them alone when this TAF lacks them would show the previous TAF's times.
  if (validEl) {
    validEl.textContent = (parsed.validFrom && parsed.validTo)
      ? `Valid ${formatTafTime(parsed.validFrom)} – ${formatTafTime(parsed.validTo)}`
      : 'Valid period could not be read';
  }
  if (issuedEl) {
    issuedEl.textContent = parsed.issueTime
      ? `Issued D${String(parsed.issueTime.day).padStart(2,'0')} ${String(parsed.issueTime.hour).padStart(2,'0')}:${String(parsed.issueTime.min).padStart(2,'0')}Z`
      : 'Issue time could not be read';
  }

  // Raw TAF display
  const rawEl = document.getElementById('taf-raw');
  if (rawEl) rawEl.textContent = parsed.raw;

  // Visual overview band
  const overviewEl = document.getElementById('taf-overview');
  if (overviewEl) {
    const notes = (parsed.notes || []).map(n => `<p class="decoder-note">${keepSign(escHtml(n))}</p>`).join('');
    const warnings = parsed.warnings.map(w => `<p class="decoder-error">${escHtml(w)}</p>`).join('');
    overviewEl.innerHTML = notes + warnings + buildTafOverview(parsed);
  }

  // Hour-by-hour slider
  if (typeof renderTafSlider === 'function') renderTafSlider(parsed, now);

  // Timeline (detailed cards)
  const timelineEl = document.getElementById('taf-timeline');
  if (timelineEl) {
    timelineEl.innerHTML = parsed.groups.map(g => buildGroupCard(g)).join('');
  }

  output.hidden = false;
  output.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── Visual overview: prevailing band + change-group overlays ──

function buildTafOverview(parsed) {
  const base = tafTimeBase(parsed);
  if (!base) return '';
  const dur = base.dur;
  const off = t => Math.max(0, Math.min(dur, base.toHours(t)));
  const pct = h => (h / dur * 100);

  const CAT = { VFR: '#3a7d44', MVFR: '#1a5ba6', IFR: '#b53d1f', LIFR: '#7b2d8b' };

  // Prevailing band. It can change at each FM, and when each BECMG window ends.
  const changes = [0];
  for (const g of parsed.groups) {
    const at = g.type === 'FM' ? g.validFrom : (g.type === 'BECMG' ? g.validTo : null);
    if (at && base.toHours(at) > 0 && base.toHours(at) < dur) changes.push(base.toHours(at));
  }
  const times = [...new Set(changes)].sort((a, b) => a - b);
  const segments = [];
  for (const t of times) {
    const state = tafStateAtHours(parsed, base, t);
    const cat = state ? state.prevailing.category : null;
    const last = segments[segments.length - 1];
    if (last && last.cat === cat) continue;   // same category, so keep extending that segment
    if (last) last.end = t;
    segments.push({ start: t, end: dur, cat });
  }
  const band = segments.map(seg => {
    const w = pct(seg.end - seg.start);
    if (w <= 0.2) return '';
    const span = `${formatTafTime(base.timeAt(seg.start))} → ${formatTafTime(base.timeAt(seg.end))}`;
    const position = `left:${pct(seg.start).toFixed(2)}%;width:${w.toFixed(2)}%`;
    if (!seg.cat) {
      return `<div class="tl-seg tl-seg--unknown" style="${position}" title="No category ${span}"><span>${w > 12 ? 'No category' : ''}</span></div>`;
    }
    return `<div class="tl-seg" style="${position};background:${CAT[seg.cat]}" title="${seg.cat} ${span}"><span>${w > 6 ? seg.cat : ''}</span></div>`;
  }).join('');

  // Change groups — each on its own row so overlapping spans never collide
  const overlays = parsed.groups
    .filter(g => ['TEMPO', 'BECMG', 'INTER'].includes(g.type) || g.type.startsWith('PROB'))
    .map(g => {
      if (!g.validFrom || !g.validTo) return '';
      const s = off(g.validFrom), e = off(g.validTo);
      const w = pct(e - s);
      if (w <= 0.2) return '';
      const cat = (g.flightCategory || 'unknown').toLowerCase();
      const label = (GROUP_META[g.type] && GROUP_META[g.type].label) || g.type;
      return `<div class="tl-ovrow"><div class="tl-ov tl-ov-${cat}" style="left:${pct(s).toFixed(2)}%;width:${w.toFixed(2)}%" title="${label} · ${buildTimeStr(g)}"><span>${w > 10 ? escHtml(label) : '•'}</span></div></div>`;
    }).join('');

  // Hour axis every 6 h
  let ticks = '';
  for (let h = 0; h <= dur + 0.01; h += 6) {
    const hr = Math.round((parsed.validFrom.hour + h)) % 24;
    ticks += `<div class="tl-tick" style="left:${pct(Math.min(h, dur)).toFixed(2)}%"><span>${String(hr).padStart(2, '0')}Z</span></div>`;
  }

  return `<div class="tl-band">${band}</div>${overlays ? overlays : ''}<div class="tl-axis">${ticks}</div>`;
}

function gridWindChip(g) {
  return `Grid wind, not referenced to true north: ${g.raw}`;
}

function buildGroupCard(group) {
  const meta = GROUP_META[group.type] || { label: group.type, indent: false };
  const cat  = (group.flightCategory || 'unknown').toLowerCase();
  const indentClass = meta.indent ? ' taf-group--indent' : '';
  const typeKey = group.type.split(' ')[0].toLowerCase();

  const timeStr = buildTimeStr(group);
  const condStr = buildConditionsStr(group);
  const windStr = buildWindStr(group.wind);
  const visStr  = buildVisStr(group.visibility);
  const wxStr   = group.nsw ? 'No sig wx' : group.weather.map(w => w.raw).join(' ');
  const skyStr  = buildSkyStr(group.sky);

  // A group that leaves an element out shows nothing for it. A group with a token we couldn't
  // read shows that, since the element might be what we couldn't read.
  const unread = el => (group.unreadableCovers || []).includes(el);
  const chips = [
    windStr ? `<span class="taf-chip taf-chip-wind">${escHtml(windStr)}</span>`
      : group.gridWind ? `<span class="taf-chip taf-chip-wind">${escHtml(gridWindChip(group.gridWind))}</span>`
      : windInDoubt(group) && '<span class="taf-chip taf-chip-wind">Wind couldn\'t be read</span>',
    visStr ? `<span class="taf-chip taf-chip-vis">${escHtml(visStr)}</span>`
      : unread('visibility') && '<span class="taf-chip taf-chip-vis">Visibility couldn\'t be read</span>',
    wxStr ? `<span class="taf-chip taf-chip-wx">${escHtml(wxStr)}</span>`
      : unread('weather') && '<span class="taf-chip taf-chip-wx">Weather couldn\'t be read</span>',
    skyStr ? `<span class="taf-chip taf-chip-sky">${escHtml(skyStr)}</span>`
      : unread('sky') && '<span class="taf-chip taf-chip-sky">Sky couldn\'t be read</span>',
    ...group.windShears.map(ws => `<span class="taf-chip taf-chip-ws">${escHtml(buildWsStr(ws))}</span>`),
    ...(group.hazards || []).map(h => `<span class="taf-chip taf-chip-ws">${escHtml(h.label)}</span>`),
  ].filter(Boolean).join('');
  const inherited = group.unreadableInherited || [];
  const badge = group.flightCategory
    ? `<span class="cat-badge cat-${cat}">${group.flightCategory}</span>`
    : '<span class="cat-badge cat-unknown">No category</span>';

  return `<div class="taf-group taf-group--${cat}${indentClass}">
  <div class="taf-group-header">
    <span class="taf-type-label taf-type-${typeKey}">${escHtml(meta.label)}</span>
    <span class="taf-time-range">${escHtml(timeStr)}</span>
    ${badge}
  </div>
  <div class="taf-group-chips">${chips || '<span class="taf-chip-empty">No condition changes</span>'}</div>
  ${group.carriedOver ? `<p class="taf-group-carried">Carried over: ${escHtml(group.carriedOver)}</p>` : ''}
  ${inherited.length ? `<p class="taf-group-carried">Carried over from an earlier group, but couldn't be read: ${inherited.join(', ')}</p>` : ''}
</div>`;
}

// ── Time / condition helpers ─────────────────────────────────

function formatTafTime(t) {
  if (!t) return '?';
  const hr = String(t.hour).padStart(2,'0');
  const min = t.min !== undefined ? String(t.min).padStart(2,'0') : '00';
  return `D${String(t.day).padStart(2,'0')} ${hr}:${min}Z`;
}

function buildTimeStr(group) {
  if (group.type === 'FM') {
    const from = formatTafTime(group.validFrom);
    const to   = group.validTo ? formatTafTime(group.validTo) : 'end of TAF';
    return `${from} → ${to}`;
  }
  if (group.type === 'BASE') {
    const from = formatTafTime(group.validFrom);
    const to   = group.validTo ? formatTafTime(group.validTo) : 'first change';
    return `${from} → ${to}`;
  }
  if (group.validFrom && group.validTo) {
    return `${formatTafTime(group.validFrom)} → ${formatTafTime(group.validTo)}`;
  }
  return '';
}

function buildWindStr(wind) {
  if (!wind) return '';
  if (wind.dir === 0 && wind.speed === 0) return 'Calm';
  if (wind.directionMissing) return `Direction not reported / ${wind.speed} ${wind.unit}${wind.gust ? ` G${wind.gust}` : ''}`;
  const dir = wind.dir === 'VRB' ? 'VRB' : String(wind.dir).padStart(3,'0') + '°';
  let s = `${dir} / ${wind.speed} ${wind.unit}`;
  if (wind.gust) s += ` G${wind.gust}`;
  return s;
}

function buildWsStr(ws) {
  if (ws.unread) return `Wind shear couldn't be read (${ws.raw})`;
  return `WS ${ws.altitude.toLocaleString('en-US')} ft: ${ws.dir}° / ${ws.speed} ${ws.unit}`;
}

function buildVisStr(vis) {
  if (!vis) return '';
  if (vis.cavok) return 'CAVOK';
  if (vis.plus)  return `>${vis.value} SM`;
  if (vis.raw)   return vis.raw;
  return `${vis.value} ${vis.unit}`;
}

function buildSkyStr(sky) {
  if (!sky || sky.length === 0) return '';
  return sky.map(l => {
    if (l.height === null) return l.raw || l.cover;
    const ht = (l.height / 100).toString().padStart(3,'0');
    return l.cover + ht + (l.cb ? l.cb : '');
  }).join(' ');
}

function buildConditionsStr(group) {
  const parts = [];
  if (group.wind) parts.push(buildWindStr(group.wind));
  if (group.visibility) parts.push(buildVisStr(group.visibility));
  group.weather.forEach(w => parts.push(w.raw));
  parts.push(buildSkyStr(group.sky));
  return parts.filter(Boolean).join('  ·  ');
}

// Note: airport-code live fetch was removed (see decoder.html comment) —
// aviationweather.gov sends no CORS headers, so it can't succeed from a
// static site at all, hosted or not. Revisit if a host-locked proxy is built.

// ── TAF init ─────────────────────────────────────────────────

// True when the text has a station name but nothing a forecast is made of: no valid period and no
// readable wind, visibility, weather, sky, or wind shear in any group. A bare word like "THIS" reads
// as a station, so without this check it would show a decoded-looking card with a made-up station.
// A TAF with readable weather but a valid period we can't use (for example over 30 hours) still decodes.
function tafNothingReadable(parsed) {
  if (parsed.validFrom && parsed.validTo) return false;
  return (parsed.groups || []).every(g =>
    !g.wind && !g.visibility && !(g.weather && g.weather.length) && !(g.sky && g.sky.length) && !g.windShears.some(ws => !ws.unread) && !g.nsw);
}

function initTafDecoder() {
  const tafInput   = document.getElementById('taf-input');
  const btnDecodeTaf = document.getElementById('btn-decode-taf');
  const btnExampleTaf = document.getElementById('btn-example-taf');
  const tafError      = document.getElementById('taf-error');

  function showTafError(msg) {
    if (tafError) { tafError.textContent = msg; tafError.hidden = false; }
  }
  function clearTafError() {
    if (tafError) { tafError.textContent = ''; tafError.hidden = true; }
  }
  function hideTafOutput() {
    const el = document.getElementById('taf-output');
    if (el) el.hidden = true;
  }

  if (btnDecodeTaf && tafInput) {
    btnDecodeTaf.addEventListener('click', () => {
      clearTafError();
      // Clear the previous result first. A failed decode must show only its error, so an old TAF
      // can't be read as the new one.
      hideTafOutput();
      const raw = tafInput.value.trim();
      if (!raw) { showTafError('Paste a TAF to decode.'); return; }
      try {
        const parsed = parseTaf(raw);
        if (!parsed.station) { showTafError('Could not parse — check that this is a valid TAF.'); return; }
        if (tafNothingReadable(parsed)) {
          showTafError('Could not read a forecast from this text. It has no valid period (like 0303/0406) and no readable wind, visibility, weather, or sky. Check that this is a complete TAF.');
          return;
        }
        renderTaf(parsed);
      } catch (e) {
        hideTafOutput();
        showTafError('Parse error: ' + e.message);
      }
    });
  }

  const TAF_EXAMPLES = [
    // Real TAFs from aviationweather.gov, 2026-11-03. BECMG and PROB40 appear only in the
    // foreign one, because NWS TAFs don't use them (AIM 7-1-29).
    'TAF KDFW 030259Z 0303/0406 17016KT P6SM SCT040 BKN060 FM030400 18015G25KT P6SM VCTS SCT035CB BKN050 TEMPO 0305/0307 26025G40KT 2SM +TSRA BKN025CB FM030800 21012KT P6SM FEW025 SCT120 FM031100 30015G25KT P6SM SCT050',
    'TAF KBNA 022320Z 0300/0406 17010KT P6SM FEW050 BKN250 FM031500 17014G24KT P6SM BKN035 OVC050 FM040100 16004G23KT P6SM BKN025 OVC080 PROB30 0401/0406 -SHRA BKN009',
    'TAF EGKK 022308Z 0300/0406 01008KT 9999 SCT016 TEMPO 0300/0307 BKN014 PROB40 TEMPO 0310/0318 03015G25KT 5000 SHRA BKN012 BECMG 0321/0324 08010KT',
  ];
  let tafExIdx = 0;

  if (btnExampleTaf && tafInput) {
    btnExampleTaf.addEventListener('click', () => {
      tafInput.value = TAF_EXAMPLES[tafExIdx % TAF_EXAMPLES.length];
      tafExIdx++;
      clearTafError();
      hideTafOutput();
    });
  }

}

document.addEventListener('DOMContentLoaded', initTafDecoder);
