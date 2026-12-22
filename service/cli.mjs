// Stage-1 test CLI for the requests-based core (single 'local' user). Usage:
//   node service/cli.mjs enroll              headful login once, capture + save your cookie jar
//   node service/cli.mjs status              show clock state + stored session info
//   node service/cli.mjs punch in            dry run: say what it WOULD do
//   node service/cli.mjs punch out --live    actually toggle (respects the 60s cooldown)
import 'dotenv/config';
import { getUser } from './store.mjs';
import { getClockState, punch } from './darwin.mjs';
import { enrollInteractive } from './enroll.mjs';
import { msg } from './messages.mjs';

const [cmd, arg] = process.argv.slice(2);
const LIVE = process.argv.includes('--live');
const SLACK_ID = 'local';
const log = (...a) => console.log(new Date().toISOString(), ...a);

function need() {
  const u = getUser(SLACK_ID);
  if (!u) { console.error('No enrolled session. Run:  node service/cli.mjs enroll'); process.exit(1); }
  return u;
}

switch (cmd) {
  case 'enroll': {
    const r = await enrollInteractive({ slack_id: SLACK_ID, headless: false });
    console.log('\n' + msg.enrolled(r) + '\n');
    break;
  }
  case 'status': {
    const u = need();
    const st = await getClockState(u);
    if (!st.alive) { console.log(msg.sessionDead({ name: u.name })); break; }
    console.log(`👤 ${u.name} · employee ${u.employee_id} · ${Object.keys(u.jar).length} cookies saved · status: ${u.status}`);
    console.log(st.state === 'in' ? '🟢 Currently *clocked in*.' : '🔴 Currently *clocked out*.');
    break;
  }
  case 'punch': {
    if (!['in', 'out'].includes(arg)) { console.error('usage: punch in|out [--live]'); process.exit(2); }
    const u = need();
    if (!LIVE) {
      const st = await getClockState(u);
      if (!st.alive) { console.log(msg.sessionDead({ name: u.name })); break; }
      console.log(st.state === arg ? msg.already({ want: arg }) : `🔎 Dry run: I would clock you *${arg}* now (add --live to do it).`);
      break;
    }
    const r = await punch(u, arg);
    console.log(msg.fromPunch(r, { name: u.name, tz: u.tz, want: arg }));
    break;
  }
  default:
    console.error('commands: enroll | status | punch in|out [--live]');
    process.exit(2);
}
