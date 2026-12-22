// Manage holidays.json.
//   node holidays.mjs list
//   node holidays.mjs add 2026-11-09 "Diwali"
//   node holidays.mjs add-range 2026-12-24 2026-12-26 "Year-end break"
//   node holidays.mjs remove 2026-11-09
//   node holidays.mjs check [YYYY-MM-DD]     (would the bot skip that day?)
import fs from 'node:fs';
import { HOLIDAYS_FILE, loadHolidays, skipReason, ymd } from './schedule-check.mjs';

const [cmd, a, b, c] = process.argv.slice(2);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const save = list => {
  const data = JSON.parse(fs.readFileSync(HOLIDAYS_FILE, 'utf8'));
  data.holidays = list.sort((x, y) => (x.from ?? x.date).localeCompare(y.from ?? y.date));
  fs.writeFileSync(HOLIDAYS_FILE, JSON.stringify(data, null, 2) + '\n');
};
const fmt = h => `${h.from && h.to && h.from !== h.to ? `${h.from} to ${h.to}` : (h.date ?? h.from)}${h.name ? `  ${h.name}` : ''}`;
const bad = m => { console.error(m); process.exit(2); };

const list = loadHolidays();
if (cmd === 'list') {
  console.log(list.length ? list.map(fmt).join('\n') : '(no holidays configured)');
} else if (cmd === 'add') {
  if (!DATE.test(a ?? '') || isNaN(new Date(a))) bad('usage: node holidays.mjs add YYYY-MM-DD ["name"]');
  save([...list.filter(h => h.date !== a), { date: a, ...(b ? { name: b } : {}) }]); console.log('added', a);
} else if (cmd === 'add-range') {
  if (!DATE.test(a ?? '') || !DATE.test(b ?? '') || a > b) bad('usage: node holidays.mjs add-range FROM TO ["name"]');
  save([...list, { from: a, to: b, ...(c ? { name: c } : {}) }]); console.log('added', a, 'to', b);
} else if (cmd === 'remove') {
  const next = list.filter(h => h.date !== a && !(h.from === a));
  if (next.length === list.length) bad(`no holiday starting ${a}`);
  save(next); console.log('removed', a);
} else if (cmd === 'check') {
  const d = a ? new Date(`${a}T12:00:00`) : new Date();
  const r = skipReason(d);
  console.log(`${ymd(d)}: ${r ? `SKIP (${r})` : 'working day, will punch'}`);
} else {
  bad('commands: list | add DATE [name] | add-range FROM TO [name] | remove DATE | check [DATE]');
}
