// Entry point for the scheduled jobs:  node run-daily.mjs in|out
// Skips weekends/holidays and days already done, refuses to punch outside a sane time window, keeps the Mac awake
// while it works, waits for the network, retries transient failures (but never an auth problem or an OTP-stage
// failure, since each retry would send another OTP email), and reports every outcome to Slack (WEBHOOK_URL) and
// a macOS notification. Logs to logs/daily.log.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { skipReason, ymd } from './schedule-check.mjs';
import { notify } from './notify.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
process.chdir(ROOT);
const WANT = process.argv[2];
if (!['in', 'out'].includes(WANT)) { console.error('usage: node run-daily.mjs in|out'); process.exit(2); }
const WHAT = WANT === 'in' ? 'Clock in' : 'Clock out';
const DONE_STATE = WANT === 'in' ? 'clocked in' : 'clocked out';

// Local-time windows (minutes after midnight) in which a punch is allowed.
const WINDOW = { in: [9 * 60, 19 * 60], out: [17 * 60, 23 * 60 + 59] }[WANT];
const ATTEMPTS = 3, RETRY_DELAY_MS = 2 * 60_000, ATTEMPT_TIMEOUT_MS = 10 * 60_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hhmm = (d = new Date()) => d.toTimeString().slice(0, 5);

fs.mkdirSync('logs', { recursive: true });
fs.mkdirSync('state', { recursive: true });
const logFile = path.join('logs', 'daily.log');
const log = (...a) => { const line = `${new Date().toString().slice(0, 24)} [${WANT}] ${a.join(' ')}`; console.log(line); fs.appendFileSync(logFile, line + '\n'); };

const why = skipReason();
if (why) {
  log(`skipped: ${why}`);
  if (why !== 'weekend') await notify('skip', `${WHAT} skipped`, why);
  process.exit(0);
}

const doneMarker = path.join('state', `done-${ymd()}-${WANT}`);
if (fs.existsSync(doneMarker)) {
  log('skipped: already done today');
  await notify('info', `${WHAT}: already done today`, 'A previous run today already handled this, so I did nothing.');
  process.exit(0);
}

const now = new Date(), mins = now.getHours() * 60 + now.getMinutes();
if (mins < WINDOW[0] || mins > WINDOW[1]) {
  log(`skipped: ${hhmm(now)} is outside the allowed window for clock ${WANT}`);
  await notify('warn', `${WHAT} NOT done`, `The job only ran at ${hhmm(now)} (allowed ${Math.floor(WINDOW[0] / 60)}:00 to ${hhmm(new Date(2000, 0, 1, 0, WINDOW[1]))}), probably because the Mac was asleep. Please punch manually.`);
  process.exit(0);
}

// A DarkWake (lid closed) lets the Mac fall back asleep mid-run. Hold a no-idle-sleep assertion for as long as we live.
// macOS only: on Linux the program doesn't exist and the spawn 'error' event would crash the run.
if (process.platform === 'darwin') {
  try { const c = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); } catch {}
}

async function waitForNetwork(maxMs = 3 * 60_000) {
  const end = Date.now() + maxMs;
  for (;;) {
    try { await Promise.all([dns.lookup('tsspeopleportal.darwinbox.in'), dns.lookup('imap.gmail.com')]); return true; }
    catch { if (Date.now() > end) return false; await sleep(5000); }
  }
}

const tail = out => out.split('\n').slice(-4).join('\n');
let lastProblem = 'unknown error', retriable = true;

for (let i = 1; i <= ATTEMPTS && retriable; i++) {
  log(`attempt ${i}/${ATTEMPTS}`);
  if (!(await waitForNetwork())) {
    lastProblem = 'No network (DNS failing).';
    log(lastProblem);
  } else {
    const r = spawnSync(process.execPath, ['punch.mjs', '--want', WANT, '--live'], { encoding: 'utf8', timeout: ATTEMPT_TIMEOUT_MS });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
    fs.appendFileSync(logFile, out.split('\n').map(l => '    ' + l).join('\n') + '\n');
    if (r.status === 0) {
      const noop = /already in the wanted state/.test(out);
      fs.writeFileSync(doneMarker, new Date().toISOString());
      log(noop ? 'already in wanted state, nothing to do' : 'punch OK');
      await (noop
        ? notify('info', `${WHAT}: already ${DONE_STATE}`, `Nothing to do at ${hhmm()}.`)
        : notify('ok', `${WHAT} done at ${hhmm()}`, `Portal now shows you ${DONE_STATE}.`));
      process.exit(0);
    }
    lastProblem = tail(out) || `punch.mjs exited ${r.status ?? r.signal}`;
    // Never retry what could burn login/OTP attempts (5 wrong OTPs allowed) or spam OTP emails (one per fresh login).
    if (/OTP not accepted|login failed|Gmail rejected/.test(out)) { log('not retrying: auth problem'); retriable = false; }
    else if (/OTP challenge/.test(out)) { log('not retrying: failed at the OTP stage (a retry would send another OTP email)'); retriable = false; lastProblem += '\n(Not retrying: it had reached the OTP screen, and a retry would send another OTP email.)'; }
  }
  if (retriable && i < ATTEMPTS) await sleep(RETRY_DELAY_MS);
}
log('FAILED');
await notify('fail', `${WHAT} FAILED at ${hhmm()}`, `Please punch manually.\n\`\`\`${lastProblem}\`\`\``);
process.exit(1);
