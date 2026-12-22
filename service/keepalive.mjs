// Daily session keep-alive. Runs EVERY day (weekends/holidays/leave included), silently, with NO punch and NO DM.
// It makes one read-only authenticated call per active user and re-saves the (renewed) cookie jar, which slides the
// 7-day remember-me window forward. Without this, someone away for more than a week would have to re-login; with it,
// enrollment is effectively one-time.
import 'dotenv/config';
import { allActiveUsers, saveJar, setStatus } from './store.mjs';
import { getClockState } from './darwin.mjs';

const log = (...a) => console.log(new Date().toISOString(), '[keepalive]', ...a);
const users = allActiveUsers();
log(`pinging ${users.length} session(s)`);

for (const u of users) {
  try {
    const st = await getClockState(u);
    if (!st.alive) { setStatus(u.slack_id, 'needs_relogin'); log(`${u.slack_id}: session dead → needs_relogin (will be asked on next working day)`); continue; }
    saveJar(u.slack_id, u.jar); // persist any refreshed cookies the request returned
    log(`${u.slack_id}: alive (${st.state})`);
  } catch (e) {
    log(`${u.slack_id}: ERROR ${e.message}`);
  }
}
log('done');
