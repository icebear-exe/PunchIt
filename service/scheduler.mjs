// Daily fan-out, run by systemd timers (morning → 'in', evening → 'out'):
//   node service/scheduler.mjs in
//   node service/scheduler.mjs out
// For every ACTIVE user: stay SILENT on weekends/holidays and on that user's leave days; otherwise punch and DM
// the result. punch() is idempotent (no-op if already in the wanted state), so a re-run never double-punches.
import 'dotenv/config';
import { allActiveUsers, hasLeave } from './store.mjs';
import { punch } from './darwin.mjs';
import { skipReason, ymd } from '../schedule-check.mjs';
import { msg } from './messages.mjs';
import { dmUser } from './slack-dm.mjs';

const want = process.argv[2];
if (!['in', 'out'].includes(want)) { console.error('usage: node service/scheduler.mjs in|out'); process.exit(2); }

const log = (...a) => console.log(new Date().toISOString(), `[${want}]`, ...a);
const globalSkip = skipReason();      // weekend / holiday — applies to everyone, silently
const today = ymd();

if (globalSkip) { log(`skipping everyone: ${globalSkip}`); process.exit(0); }

const users = allActiveUsers();
log(`running for ${users.length} user(s)`);

for (const u of users) {
  try {
    if (hasLeave(u.slack_id, today)) { log(`${u.slack_id}: on leave today, silent skip`); continue; }
    const r = await punch(u, want);
    if (r.ok && r.changed) {
      await dmUser(u.slack_id, want === 'in' ? msg.clockInOk({ name: u.name, tz: u.tz }) : msg.clockOutOk({ name: u.name, tz: u.tz }));
      log(`${u.slack_id}: clocked ${want}`);
    } else if (r.ok && !r.changed) {
      log(`${u.slack_id}: already clocked ${want}, no DM`);
    } else if (r.reason === 'session_dead') {
      await dmUser(u.slack_id, msg.sessionDead({ name: u.name }));
      log(`${u.slack_id}: session dead, asked to re-login`);
    } else if (/60|wait/i.test(r.reason || '')) {
      log(`${u.slack_id}: cooldown, will retry next run (no DM)`);
    } else {
      await dmUser(u.slack_id, msg.failure({ reason: r.reason }));
      log(`${u.slack_id}: failed — ${r.reason}`);
    }
  } catch (e) {
    log(`${u.slack_id}: ERROR ${e.message}`);
  }
}
log('done');
