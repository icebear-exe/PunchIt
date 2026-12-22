// Offline leave-message parser (chrono-node + rules). Turns a Slack channel message into the set of FULL days the
// author is off, or nothing when the message isn't a first-person full-day leave.
//
// Deliberately conservative — it would rather return { skip: 'reason' } (and let the bot stay silent / ask) than
// guess. The bot DM-confirms whatever this returns, so the human is the final check.
//
// NOT counted as a skip day: half / first-half / second-half days, "leaving early", WFH/remote days, and anything
// about someone else or a policy announcement.
import * as chrono from 'chrono-node';

const MONTHS = 'january february march april may june july august september october november december'.split(' ');
const WD = { sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6 };

// ── tz-safe date math on 'YYYY-MM-DD' strings (anchored at UTC noon; India has no DST) ──────────────
const todayYMD = (now = new Date(), tz = 'Asia/Kolkata') => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
};
const toUTC = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)); };
const toYMD = (dt) => dt.toISOString().slice(0, 10);
const addDays = (ymd, n) => { const dt = toUTC(ymd); dt.setUTCDate(dt.getUTCDate() + n); return toYMD(dt); };
const dow = (ymd) => toUTC(ymd).getUTCDay();
const pad = (n) => String(n).padStart(2, '0');

function normalize(t) {
  return (t || '')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/\btomm?or?r?ow\b|\btomorow\b|\btmrw?\b/g, 'tomorrow')
    .replace(/[–—]/g, '-')
    .replace(/\bthe (\d{1,2})(st|nd|rd|th)\b/g, '$1$2') // "to the 14th" → "to 14th" so chrono links the range
    .replace(/\s+/g, ' ')
    .trim();
}

// ── classification gates ────────────────────────────────────────────────────────────────────────
const HAS_LEAVE = /\bleaves?\b|\booo\b|\bday off\b|\bday-off\b/;
const FIRST_PERSON = /\bi\b|\bi'|\bmy\b|\bme\b|\bam\b/;
// Talking about someone else / policy / asking others — not the author's own leave.
const THIRD_PARTY = /\bwhoever\b|\banyone\b|\beveryone\b|\bif you\b|\byou can\b|\byou are\b|\bplease (just|avoid|react|update|send|use|feel)\b|\bcarry forward\b|\breact if\b|\bavoid (any|doing)\b|\bapplied for leave\b|\b(is|are) on leave\b|\bon leave\?\b/;
// Partial presence — the person still works part of the day, so NOT a full skip.
// Half-day / partial-presence markers — the person still works part of the day.
const PARTIAL = /\bhalf[\s-]?day\b|\b1\/2\b|\bfirst half\b|\b1st half\b|\bsecond half\b|\b2nd half\b|\b\d+(\.\d+)?\s*days?\b[^.]*\bhalf\b/;
// Leaving early / departing — NOT a day off. Note: does NOT match "on leave for …" (that's a duration).
const DEPARTURE = /\bleaving (for|to|early|a bit|a little|office|at|around|in|by)\b|\bleave office\b|\bleave (early|around|at|by|in)\b|\bcatch (a|my|the) (train|bus|flight)\b|\blog(ging)? off\b|\bearly today\b/;
const WFH = /\bwfh\b|work(ing)? from home|work(ing)? remotely|\bremote(ly)?\b/;

// Remove WFH clauses so their dates aren't picked up as leave (e.g. "...and will be doing WFH on 4,5 Nov").
function stripWFH(s) {
  return s.replace(/\b(and |will be |i('ll| will)? be |be )?(doing )?(wfh|work(ing)? from home|work(ing)? remotely|remote(ly)?)[^.]*?(?=(\band\b|\bbut\b|\bhowever\b|[.;]|$))/g, ' ');
}

// ── date extractors ─────────────────────────────────────────────────────────────────────────────
function monthInText(s) { for (let i = 0; i < 12; i++) if (new RegExp(`\\b${MONTHS[i].slice(0, 3)}`).test(s)) return i; return null; }
function distinctMonths(s) { const set = new Set(); for (let i = 0; i < 12; i++) if (new RegExp(`\\b${MONTHS[i].slice(0, 3)}`).test(s)) set.add(i); return [...set]; }

// Standalone ordinals like "on the 31st" that chrono misses on their own. Skipped when 2+ months are mentioned
// (cross-month ambiguity, e.g. "21st Dec to 1st Jan") — chrono handles those ranges correctly instead.
function ordinalDays(s, base) {
  const out = new Set();
  const dm = distinctMonths(s);
  if (dm.length >= 2) return out;
  const [by, bm] = base.split('-').map(Number);
  const month = dm.length === 1 ? dm[0] : bm - 1;
  for (const m of s.matchAll(/\b(\d{1,2})(st|nd|rd|th)\b/g)) {
    const d = Number(m[1]);
    if (d < 1 || d > 31) continue;
    out.add(`${month < bm - 1 ? by + 1 : by}-${pad(month + 1)}-${pad(d)}`);
  }
  return out;
}

// Relative words → day list (today, tomorrow, day after tomorrow, next N days, this/next week, weekday names).
function relativeDays(s, base) {
  const days = new Set();
  const dayAfter = /\bday after tomorrow\b/.test(s);
  if (dayAfter) days.add(addDays(base, 2));
  if (/\btomorrow\b/.test(s)) days.add(addDays(base, 1));
  if (/\btoday\b/.test(s)) days.add(base);
  const nextN = s.match(/\bnext (\d+|two|three|couple of)\s*days?\b/);
  if (nextN) { const n = { two: 2, three: 3, 'couple of': 2 }[nextN[1]] ?? Number(nextN[1]); for (let i = 1; i <= n; i++) days.add(addDays(base, i)); }
  // "next week" → Mon–Fri of next week (low-confidence; flagged vague by the caller)
  if (/\bnext week\b/.test(s)) {
    let mon = null, c = base;
    for (let i = 1; i <= 7; i++) { c = addDays(base, i); if (dow(c) === 1) { mon = c; break; } }
    if (mon) for (let k = 0; k < 5; k++) days.add(addDays(mon, k));
  }
  // weekday mentions: "on monday", "this tuesday", "till friday", "on monday" → next occurrence (incl today only if "today")
  for (const [name, d] of Object.entries(WD)) {
    const re = new RegExp(`\\b(on |this |next |till |until |through |by )?${name}\\b`);
    if (re.test(s)) {
      let cur = base, hit = null;
      for (let i = 1; i <= 7; i++) { cur = addDays(cur, 1); if (dow(cur) === d) { hit = cur; break; } }
      if (hit) days.add(hit);
    }
  }
  return days;
}

// Bare day-number lists: "24, 28, 29, 30 and 31st" → attach to a month in the text (else current month).
function listDays(s, base) {
  const out = new Set();
  const m = s.match(/\b\d{1,2}(st|nd|rd|th)?(\s*(,\s*and|,|and|&)\s*\d{1,2}(st|nd|rd|th)?){1,}\b/g);
  if (!m) return out;
  const mon = monthInText(s);
  const [by, bm] = base.split('-').map(Number);
  for (const grp of m) {
    const nums = (grp.match(/\d{1,2}/g) || []).map(Number).filter((n) => n >= 1 && n <= 31);
    for (const d of nums) {
      let month = mon != null ? mon : bm - 1; // 0-based
      let year = by;
      // if month is behind current month, assume next year (forward-looking)
      if (month < bm - 1) year += 1;
      out.add(`${year}-${pad(month + 1)}-${pad(d)}`);
    }
  }
  return out;
}

// chrono for explicit single dates and ranges ("18th dec to 24th dec", "december 21 to january 01", "Aug 26-28").
function chronoDays(s, base) {
  const out = new Set();
  const refDate = toUTC(base);
  for (const r of chrono.parse(s, refDate, { forwardDate: true })) {
    const mk = (c) => c && `${c.get('year')}-${pad(c.get('month'))}-${pad(c.get('day'))}`;
    const start = mk(r.start);
    const end = r.end ? mk(r.end) : start;
    if (!start) continue;
    let d = start, guard = 0;
    while (d <= end && guard++ < 90) { out.add(d); d = addDays(d, 1); }
  }
  return out;
}

/**
 * parseLeave(text, { now, tz }) →
 *   { days: ['YYYY-MM-DD', ...], confidence: 'high'|'low', flags:{partial,wfh,thirdParty} }
 *   or { days: [], skip: 'no-leave'|'third-party'|'partial-only'|'wfh-only'|'no-date' }
 */
export function parseLeave(text, { now = new Date(), tz = 'Asia/Kolkata' } = {}) {
  const base = todayYMD(now, tz);
  const raw = normalize(text);

  if (!HAS_LEAVE.test(raw)) return { days: [], skip: 'no-leave' };
  if (!FIRST_PERSON.test(raw)) return { days: [], skip: 'third-party' };
  // third-party / policy, unless it's clearly the author ("i ... leave")
  const selfLeave = /\bi\b[^.]*\bleaves?\b|\bi'?(ll|m| am| will| would| am)\b[^.]*\bleave\b|\btaking (a )?leave\b|\bon (a )?(planned |sick |optional |birthday |half )?leave\b/;
  if (THIRD_PARTY.test(raw) && !selfLeave.test(raw)) return { days: [], skip: 'third-party' };

  const flags = { partial: PARTIAL.test(raw) || DEPARTURE.test(raw), wfh: WFH.test(raw), thirdParty: false };

  // Half-day = the person attends part of the day → never a skip, whatever date is attached.
  if (PARTIAL.test(raw)) return { days: [], skip: 'partial-only', flags };

  const cleaned = stripWFH(raw);
  const rel = relativeDays(cleaned, base);
  const lst = listDays(cleaned, base);
  const ord = ordinalDays(cleaned, base);
  const chr = chronoDays(cleaned, base);
  // "Explicit date" = a real month/number token (NOT chrono's reading of today/tomorrow).
  const explicitDate = lst.size > 0 || ord.size > 0 || monthInText(cleaned) != null;

  // Leaving early / departure with no concrete future full-day leave → present today, never skip.
  if (DEPARTURE.test(raw) && !explicitDate) return { days: [], skip: 'partial-only', flags };

  const list = [...new Set([...rel, ...lst, ...ord, ...chr])].filter((d) => d >= base).sort();
  if (!list.length) {
    if (flags.wfh) return { days: [], skip: 'wfh-only', flags };
    return { days: [], skip: 'no-date', flags };
  }

  // Confidence: explicit dates / clear relative = high; vague week phrasings or WFH-mixed = low (bot will DM to confirm).
  const vague = /\bnext week\b|\bfollowing week\b|\bthis week\b|\bupcoming week\b|\bfor a week\b|\bentire week\b|\bnext (two|three|\d+) weeks?\b|\bweek after\b/.test(raw);
  const confidence = vague || flags.wfh ? 'low' : 'high';
  return { days: list, confidence, flags };
}

export const _internals = { normalize, relativeDays, listDays, chronoDays, todayYMD };
