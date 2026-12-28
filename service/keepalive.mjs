// Daily session keep-alive. Runs EVERY day (weekends/holidays/leave included), with NO punch. Silent while the
// session is alive; the one time it finds a session dead it DMs that user once to re-login, then stops tracking them.
// It makes one read-only authenticated call per active user and re-saves the (renewed) cookie jar, which slides the
// 7-day remember-me window forward. Without this, someone away for more than a week would have to re-login; with it,
// enrollment is effectively one-time.
import 'dotenv/config';
import { allActiveUsers, saveJar, setStatus } from './store.mjs';
import { getClockState } from './darwin.mjs';
import { msg } from './messages.mjs';
import { dmUser } from './slack-dm.mjs';

const log = (...a) => console.log(new Date().toISOString(), '[keepalive]', ...a);
const users = allActiveUsers();
log(`pinging ${users.length} session(s)`);

for (const u of users) {
  try {
    const st = await getClockState(u);
    if (!st.alive) {
      // Transition active → needs_relogin happens exactly once here, so DM the user right now to
      // re-login. Without this they'd silently drop off the active list and never be prompted.
      setStatus(u.slack_id, 'needs_relogin');
      try { await dmUser(u.slack_id, msg.sessionDead({ name: u.name })); }
      catch (e) { log(`${u.slack_id}: re-login DM failed — ${e.message}`); }
      log(`${u.slack_id}: session dead → needs_relogin (DMed to re-login)`);
      continue;
    }
    saveJar(u.slack_id, u.jar); // persist any refreshed cookies the request returned
    log(`${u.slack_id}: alive (${st.state})`);
  } catch (e) {
    log(`${u.slack_id}: ERROR ${e.message}`);
  }
}
log('done');
