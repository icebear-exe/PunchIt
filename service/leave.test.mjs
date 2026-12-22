// Runs real channel messages through parseLeave with a fixed "now" so relative dates are reproducible.
//   node service/leave.test.mjs
import { parseLeave } from './leave.mjs';

const NOW = new Date('2026-12-16T12:00:00+05:30'); // reference "today" for relative phrasing
const C = { reset: '\x1b[0m', dim: '\x1b[2m', g: '\x1b[32m', y: '\x1b[33m', r: '\x1b[31m', c: '\x1b[36m' };

// [ message, what-we-expect (for the human reading the table) ]
const CASES = [
  // — simple relative (the common case) —
  ["Hi team, I'll be on leave tomorrow", 'tomorrow'],
  ["Hi team, i'll be on leave tommorow", 'tomorrow (typo)'],
  ['Hi team, I am on leave today due to an emergency', 'today'],
  ["I'll be on leave tomorrow for Dussehra", 'tomorrow'],
  ["Hi team, I'll be on birthday leave tommorow.", 'tomorrow'],
  ['Hi team I will be on leave for the next 2 days.', 'next 2 days'],
  ["Hi team, I'll be on leave today and tomorrow", 'today + tomorrow'],
  ["I'll be on leave this tuesday and wednesday", 'Tue + Wed'],
  ['Hi Team, I will be on leave on Friday.', 'next Friday'],
  ['Hi Team, I will be on a planned leave from tomorrow till Tuesday', 'tomorrow..Tue'],
  // — explicit dates / ranges / lists —
  ["Team i'll be on leave on 28,29,30 and 31st Dec'26.", '28–31 Dec'],
  ["Team, I'll be on leave on 24, 28, 29, 30, and 31st.", '24,28,29,30,31 Dec'],
  ['I would be on leave from 18th dec to 24th dec.', '18–24 Dec'],
  ['I will be on leave from 21st Dec to 1st Jan', '21 Dec–1 Jan'],
  ["I'll be on planned leave from 18th Dec till 1st Jan", '18 Dec–1 Jan'],
  ["I'll be on leave from December 21 to January 01.", '21 Dec–1 Jan'],
  ['I will be on planned leave from 9th December 2026 to 11th December 2026.', '9–11 Dec'],
  ['I will be on leave from December 10th to the 14th.', '10–14 Dec'],
  ['hey team i am on leaves from 24th - 31st dec.', '24–31 Dec'],
  ["I'll be on leave from 21st-25th December and on 31st December", '21–25 + 31 Dec'],
  // — half / partial / departure (should NOT skip) —
  ['Hi Team, I am on second half leave today', 'PARTIAL → no skip'],
  ['I request a 1/2 day leave today', 'PARTIAL → no skip'],
  ['I\'ll be on a half-day leave today and tomorrow', 'PARTIAL → no skip'],
  ['Hi team, leaving a little early today, having a headache.', 'DEPARTURE → no skip'],
  ['I need to leave office around 5pm today.', 'DEPARTURE → no skip'],
  // — WFH (not leave) / mixed —
  ['Hi team, I will be doing WFH tomorrow and will be on leave on Tuesday (29th sept).', 'leave Tue only, not WFH'],
  ['I will be on leave 2,3,6 Nov and will be doing WFH on 4,5 Nov.', 'leave 2,3,6 Nov only'],
  ["I'll be on leave tomorrow and will WFH on Thursday and Friday.", 'tomorrow only'],
  // — noise / third-party / policy (ignore) —
  ['@channel whoever has applied for leave please update your calendar accordingly.', 'IGNORE'],
  ['I need app uptime data, Mukesh is on leave. Does any one have idea?', 'IGNORE'],
  ['@channel If you are on leave, then please just ooo on your calendar.', 'IGNORE'],
  ['you can only carry forward 8 annual leaves into the next year.', 'IGNORE'],
  // — vague week —
  ['I will be on leave next week and on the 31st as well.', 'next week (low) + 31'],
  ["I'll be on leave for the entire week (1st-4th Dec)", '1–4 Dec'],
];

let i = 0;
for (const [msg, expect] of CASES) {
  const r = parseLeave(msg, { now: NOW });
  const got = r.skip ? `${C.y}skip:${r.skip}${C.reset}` : `${C.g}${r.days.join(', ')}${C.reset} ${C.dim}(${r.confidence})${C.reset}`;
  const fl = r.flags && (r.flags.partial || r.flags.wfh) ? `${C.c}[${[r.flags.partial && 'partial', r.flags.wfh && 'wfh'].filter(Boolean).join(',')}]${C.reset}` : '';
  console.log(`${C.dim}${String(++i).padStart(2)}.${C.reset} ${msg.slice(0, 62).padEnd(64)}`);
  console.log(`    expect: ${C.dim}${expect}${C.reset}`);
  console.log(`    got:    ${got} ${fl}\n`);
}
