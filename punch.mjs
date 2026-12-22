// Daily clock in/out for Darwinbox.
//   node punch.mjs --want in            dry run: log in, read state, say what it WOULD do
//   node punch.mjs --want out --live    actually punch if the state differs
// State is read from /Commondata/menu (clock_options.clock_state: clocked_in | clocked_out).
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { skipReason } from './schedule-check.mjs';

const args = process.argv.slice(2);
const flag = n => { const i = args.indexOf(`--${n}`); return i < 0 ? null : (args[i + 1]?.startsWith('--') || args[i + 1] === undefined ? true : args[i + 1]); };
const WANT = flag('want');            // 'in' | 'out'
const LIVE = args.includes('--live');
if (!['in', 'out'].includes(WANT)) { console.error('usage: node punch.mjs --want in|out [--live]'); process.exit(2); }

// Weekends and holidays.json days are skipped before any browser or login happens. --force overrides (manual use).
if (!args.includes('--force')) {
  const why = skipReason();
  if (why) { console.log(new Date().toISOString(), `skipping: ${why} (use --force to punch anyway)`); process.exit(0); }
}

const BASE = 'https://tsspeopleportal.darwinbox.in';
const DIR = path.resolve('state'); const PROFILE = path.join(DIR, 'profile');
fs.mkdirSync(DIR, { recursive: true });
const { DARWIN_EMPLOYEE_ID, DARWIN_EMPLOYEE_PASSWORD, GMAIL_USER, GMAIL_APP_PASSWORD } = process.env;
const log = (...a) => console.log(new Date().toISOString(), ...a);
const shot = (page, n) => page.screenshot({ path: path.join(DIR, `${n}.png`) }).catch(() => {});

// Polls Gmail for the OTP mail. Network errors (Wi-Fi drop, DNS, Mac waking from sleep) are retried until the
// deadline; a wrong app password fails immediately. At least 3 tries are made even if the clock jumped past the
// deadline while the Mac slept.
async function fetchOtp(sinceMs, timeoutMs = 5 * 60_000, stop = { value: false }) {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD) throw new Error('OTP needed but GMAIL_USER / GMAIL_APP_PASSWORD missing in .env');
  const deadline = Date.now() + timeoutMs;
  let tries = 0, lastErr;
  while (!stop.value && (Date.now() < deadline || tries < 3)) {
    tries++;
    if (tries % 6 === 0) log(`still waiting for the OTP email (${tries} inbox checks so far)`);
    const c = new ImapFlow({
      host: 'imap.gmail.com', port: 993, secure: true, logger: false,
      auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD.replace(/\s+/g, '') },
      connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000,
    });
    c.on('error', () => {}); // surfaced through the awaited calls below; an unhandled 'error' event would crash the process
    try {
      await c.connect();
      const lock = await c.getMailboxLock('INBOX');
      try {
        const uids = await c.search({ subject: 'Unrecognized Login', since: new Date(sinceMs - 86_400_000) });
        for (const uid of uids.sort((a, b) => b - a).slice(0, 5)) {
          const m = await c.fetchOne(uid, { source: true, internalDate: true });
          if (new Date(m.internalDate).getTime() < sinceMs - 60_000) continue; // older than this login attempt
          // The mail is HTML + quoted-printable, so the raw source can split "OTP:" from the digits. Parse it first.
          const parsed = await simpleParser(m.source);
          const text = (parsed.text || (parsed.html || '').replace(/<[^>]+>/g, ' ')).replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
          const hit = text.match(/OTP\s*:?\s*(\d{4,8})/i);
          if (hit) return hit[1];
        }
      } finally { lock.release(); }
    } catch (e) {
      if (e.authenticationFailed) throw new Error('Gmail rejected GMAIL_USER / GMAIL_APP_PASSWORD (check IMAP is enabled and the app password is right)');
      lastErr = e; log(`Gmail not reachable yet (${e.code ?? e.message}), retrying`);
    } finally { await c.logout().catch(() => {}); }
    await new Promise(r => setTimeout(r, 5000));
  }
  if (stop.value) return null;
  throw new Error(`Timed out waiting for OTP email${lastErr ? ` (last error: ${lastErr.message})` : ''}`);
}

// Gmail first; in an interactive terminal you can also just type a code you received (e.g. it went to your phone).
async function getOtp(sinceMs) {
  const stop = { value: false };
  const mail = fetchOtp(sinceMs, undefined, stop);
  mail.catch(() => {}); // if a typed code wins the race, a late Gmail error must not become an unhandled rejection
  if (!process.stdin.isTTY) return mail;
  const rl = (await import('node:readline')).createInterface({ input: process.stdin });
  console.log('Waiting for the OTP email. If you already have the code (e.g. by SMS), type it here and press Enter.');
  const typed = new Promise(res => rl.on('line', l => /^\d{4,8}$/.test(l.trim()) && res(l.trim())));
  try { return await Promise.race([mail, typed]); }
  finally { stop.value = true; rl.close(); }
}

// Persistent profile = same "device" every run, which keeps the unrecognized-login OTP rare.
// FRESH=1: throwaway profile, stock HeadlessChrome identity, no stealth flags, no saved cookies.
// Looks like a new automated device, to try to provoke the "unrecognized login" OTP screen.
const FRESH = !!process.env.FRESH;
const ctx = await chromium.launchPersistentContext(FRESH ? fs.mkdtempSync(path.join(DIR, 'fresh-')) : PROFILE, {
  headless: !process.env.HEADED,
  slowMo: +process.env.SLOW || 0, // ms pause between actions, so a headed run is easy to follow
  viewport: { width: 1366, height: 850 },
  ...(FRESH ? {} : {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
    args: ['--disable-blink-features=AutomationControlled'],
  }),
});
// Chromium drops session cookies when it closes, so the portal login would be lost every run (and every fresh
// login risks the "unrecognized login" OTP). Keep them ourselves: saved after a confirmed login, restored here.
const SESSION = path.join(DIR, 'session.json');
if (!FRESH && fs.existsSync(SESSION)) {
  try { await ctx.addCookies(JSON.parse(fs.readFileSync(SESSION, 'utf8')).cookies); log('restored saved session'); }
  catch (e) { log('could not restore saved session:', e.message); }
}
const page = ctx.pages()[0] ?? await ctx.newPage();
const net = [];
page.on('request', r => ['xhr', 'fetch'].includes(r.resourceType()) && r.method() !== 'GET' && /clock|punch|attend/i.test(r.url()) && net.push({ method: r.method(), url: r.url(), body: (r.postData() || '').slice(0, 800) }));

const clockState = () => page.evaluate(async () => {
  const r = await fetch('/Commondata/menu?&version=v2', { credentials: 'include' });
  try { return (await r.json()).clock_options?.clock_state ?? null; } catch { return null; }
});

try {
  await page.goto(`${BASE}/ms/vibe`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  if (/user\/login/.test(page.url())) {
    if (process.env.NO_LOGIN) throw new Error('not signed in and NO_LOGIN is set: run the script once from your own terminal to sign in');
    log('not signed in, logging in');
    const at = Date.now();
    await page.fill('#UserLogin_username', DARWIN_EMPLOYEE_ID);
    await page.fill('#UserLogin_password', DARWIN_EMPLOYEE_PASSWORD);
    await page.click('#login-submit');
    await page.waitForTimeout(4000);
    const txt = (await page.locator('body').innerText()).toLowerCase();
    // Only text counts as an OTP screen; a bad password also stays on /user/login and must not trigger a 2-minute mail wait.
    if (/\/otpauth\//.test(page.url()) || (/\botp\b|one.time|unrecognized|verification code/.test(txt) && !/punched/.test(txt))) {
      log('OTP challenge, reading Gmail');
      await shot(page, 'otp-page'); // so the selectors can be fixed if this screen looks different
      // Real screen (seen on mobile): one text box, RESEND (disabled for 30s, max 3) and SUBMIT. Max 5 wrong OTPs, so we try exactly once.
      // Real markup: <input type="text" name="otp" id="otp">. Fall back to the generic pick if Darwinbox ever renames it.
      const input = page.locator('#otp').or(page.locator('input[type=text]:visible, input[type=tel]:visible, input[type=number]:visible').filter({ hasNot: page.locator('#UserLogin_username, #UserLogin_password') })).last();
      await input.fill(await getOtp(at));
      const btn = page.getByRole('button', { name: /^\s*submit\s*$/i }).or(page.getByRole('button', { name: /verify|validate|continue/i })).first();
      if (await btn.count()) await btn.click(); else await page.keyboard.press('Enter');
      await page.waitForTimeout(5000);
      const after = (await page.locator('body').innerText()).toLowerCase();
      if (/\/otpauth\//.test(page.url()) || /unrecognized login|enter the otp/.test(after)) { await shot(page, 'otp-rejected'); throw new Error('OTP not accepted (still on OTP screen), see state/otp-rejected.png'); }
    }
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    if (/user\/login/.test(page.url())) { await shot(page, 'login-failed'); throw new Error('login failed, see state/login-failed.png'); }
  }

  const state = await clockState();
  log('clock_state =', state, '| want =', WANT);
  // The state API can keep answering while the page itself is stale (an expired saved session): the clock chip never
  // renders. Seen 2026-11-16/17: six failed runs in a row, because that broken session was re-saved every time.
  // Reload once; if the chip is still missing, throw the session away so the retry logs in fresh.
  const chip = page.locator('dbx-ds-bluebar-clock').first();
  const chipThere = () => chip.waitFor({ state: 'attached', timeout: 20_000 }).then(() => true, () => false);
  if (!(await chipThere())) {
    log('clock chip missing, reloading once');
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    if (!(await chipThere())) {
      const seen = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      fs.rmSync(SESSION, { force: true });
      await ctx.clearCookies().catch(() => {});
      throw new Error(`clock chip never appeared (stale session?). Saved session cleared so the next attempt logs in fresh. url=${page.url()} page="${seen}"`);
    }
  }
  if (state && !FRESH) { // signed in for real, and the page really works: remember the session for the next run
    await ctx.storageState({ path: SESSION });
    fs.chmodSync(SESSION, 0o600);
  }
  const clockedIn = state === 'clocked_in';
  if ((WANT === 'in') === clockedIn) { log('already in the wanted state, nothing to do'); }
  else if (!LIVE) { log(`DRY RUN: would click ${WANT === 'in' ? 'Clockin' : 'Clockout'} (re-run with --live)`); }
  else {
    // Open the clock chip, then press the action button it exposes. Selector refined after the first live test.
    await page.locator('dbx-ds-bluebar-clock').first().click();
    await page.waitForTimeout(1500);
    await shot(page, 'after-chip-click');
    const label = WANT === 'in' ? /clock[ -]?in/i : /clock[ -]?out/i;
    const action = page.getByRole('button', { name: label }).or(page.getByText(label)).first();
    if (!(await action.count())) throw new Error('action button not found, see state/after-chip-click.png');
    await action.click();
    await page.waitForTimeout(1500);
    // Some tenants pop a confirm dialog.
    const confirm = page.getByRole('button', { name: /^(confirm|yes|ok|submit)$/i }).first();
    if (await confirm.count() && await confirm.isVisible().catch(() => false)) await confirm.click();
    await page.waitForTimeout(3000);
    await shot(page, 'after-punch');
    const after = await clockState();
    log('state after punch =', after);
    fs.writeFileSync(path.join(DIR, 'punch-network.json'), JSON.stringify(net, null, 2));
    if ((after === 'clocked_in') !== (WANT === 'in')) throw new Error('punch did not change state, see state/after-punch.png');
    log('punch OK');
  }
} catch (e) {
  await shot(page, 'error'); log('ERROR', e.message); process.exitCode = 1;
} finally { await ctx.close(); }
