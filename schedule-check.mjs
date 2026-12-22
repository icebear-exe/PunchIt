// Decides whether the bot should skip a day: weekends, plus anything listed in holidays.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOLIDAYS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'holidays.json');

// Local-time YYYY-MM-DD (the Mac's timezone is what the schedule runs in).
export const ymd = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function loadHolidays(file = HOLIDAYS_FILE) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(data.holidays) ? data.holidays : [];
}

// Returns a human-readable reason to skip, or null if the day is a working day.
// Throws on an unreadable holidays file, so a typo can't silently cause a punch on a holiday.
export function skipReason(d = new Date(), file = HOLIDAYS_FILE) {
  const day = d.getDay();
  if (day === 0 || day === 6) return 'weekend';
  const today = ymd(d);
  for (const h of loadHolidays(file)) {
    const from = h.from ?? h.date, to = h.to ?? h.date;
    if (from && to && today >= from && today <= to) return `holiday${h.name ? `: ${h.name}` : ''} (${from === to ? from : `${from} to ${to}`})`;
  }
  return null;
}
