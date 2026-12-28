#!/usr/bin/env node
// punchit-enroll — one-time Darwinbox login capture, runnable from anywhere via:
//   npx -y punchit-enroll "<link the bot DMed you>"
//
// Opens a real browser, you sign in (Turnstile + OTP handled natively), and the captured session is POSTed
// straight to the PunchIt server, which saves it under your Slack user. Nothing is written locally; your
// password never leaves the Darwinbox page. Self-contained: the only dependency is Playwright.
import { chromium } from 'playwright';

const BASE = 'https://tsspeopleportal.darwinbox.in';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

// The CSRF cookie: a random-named cookie whose (url-encoded) value ends in == , not session/analytics/remember-me.
const IGNORE = /^(session|language|__cf_bm|chatbot_token)$|^_CO|^[a-f0-9]{32}$/i;
const findCsrfName = (jar) => Object.keys(jar).find((k) => !IGNORE.test(k) && /(%3D%3D|==)$/.test(jar[k]));

async function launch() {
  // Prefer the user's installed Chrome (no download); fall back to Playwright's bundled Chromium.
  // Strip the automation markers Cloudflare Turnstile flags (navigator.webdriver, the "controlled by
  // automated software" infobar), which otherwise cause the verified challenge to bounce back to login.
  const opts = {
    headless: false,
    args: ['--disable-blink-features=AutomationControlled'],
    ignoreDefaultArgs: ['--enable-automation'],
  };
  try {
    return await chromium.launch({ ...opts, channel: 'chrome' });
  } catch {
    return await chromium.launch(opts);
  }
}

async function captureSession() {
  const browser = await launch();
  // Do NOT pin a User-Agent: a hardcoded one drifts out of sync with the real (auto-updating) Chrome and
  // trips Cloudflare's UA/client-hints check. Let the browser use its own, then capture that exact string
  // so the server replays requests with the UA the cookies were actually issued to.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const user_agent = await page.evaluate(() => navigator.userAgent).catch(() => UA);
  try {
    await page.goto(`${BASE}/user/login`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    console.log('Sign in in the browser window (enable "Remember me"). Waiting up to 5 min…');

    // Poll the session API instead of waitForFunction: the SSO/Turnstile/OTP hops do full-page
    // navigations that kill a waitForFunction poller ("execution context destroyed"), so we loop
    // defensively and just retry through every navigation until the dashboard session is readable.
    const deadline = Date.now() + 5 * 60_000;
    let menu = null;
    while (Date.now() < deadline) {
      await page.waitForTimeout(2000);
      let url = '';
      try { url = page.url(); } catch {}
      if (/\/user\/login|\/otpauth/.test(url)) continue; // still on a login/OTP screen
      try {
        menu = await page.evaluate(async () => {
          const r = await fetch('/Commondata/menu?&version=v2', { credentials: 'include' });
          if (!r.ok) return null;
          try { return await r.json(); } catch { return null; }
        });
      } catch { menu = null; } // mid-navigation — retry on the next tick
      if (menu?.right_corner?.user_details?.user_id) break;
    }
    await page.waitForTimeout(1000); // let cookies settle

    const cookies = await ctx.cookies();
    const jar = {};
    for (const c of cookies) if (/darwinbox\.in$/.test(c.domain.replace(/^\./, ''))) jar[c.name] = c.value;

    const u = menu?.right_corner?.user_details || {};
    const employee_id = u.user_id;
    const name = u.fullname;
    const csrf_name = findCsrfName(jar);

    if (!employee_id) throw new Error('timed out waiting for login — reach your Darwinbox dashboard fully, then re-run the command.');
    if (!csrf_name) throw new Error('could not find the CSRF cookie — login may be incomplete');

    return { employee_id, name, csrf_name, user_agent, jar };
  } finally {
    await ctx.close();
    await browser.close();
  }
}

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: npx -y punchit-enroll "<link the bot DMed you>"');
  process.exit(2);
}

let submit;
try {
  const url = new URL(arg);
  url.pathname = '/enroll/submit'; // accept the /enroll link, target the submit endpoint
  submit = url;
} catch {
  console.error("That doesn't look like a link. Paste the full URL the bot sent you, in quotes.");
  process.exit(2);
}

// Live session cookies travel in this POST — refuse plaintext to a remote host unless explicitly allowed.
const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(submit.hostname);
if (submit.protocol !== 'https:' && !isLocal && process.env.PUNCHIT_ALLOW_INSECURE !== '1') {
  console.error(`Refusing to send your session over plain HTTP to ${submit.hostname}.`);
  console.error('The bot should hand out an https link. (For a trusted local tunnel, set PUNCHIT_ALLOW_INSECURE=1.)');
  process.exit(1);
}

console.log('Opening the Darwinbox login in a browser — sign in there (Remember me ON)…');
let s;
try {
  s = await captureSession();
} catch (e) {
  console.error('❌ Login capture failed:', e.message);
  process.exit(1);
}

console.log(`Captured the session for ${s.name || 'you'} (employee ${s.employee_id}). Sending it to the bot…`);
try {
  const res = await fetch(submit, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(s),
  });
  const j = await res.json().catch(() => ({}));
  if (res.ok && j.ok) {
    console.log('✅ Done! The bot will DM you a confirmation. You can close the browser and this window.');
  } else {
    console.error('❌ Server rejected it:', j.error || `HTTP ${res.status}`);
    process.exit(1);
  }
} catch (e) {
  console.error('❌ Could not reach the server:', e.message);
  console.error('Check the link is current (send *login* again for a fresh one) and that you have internet.');
  process.exit(1);
}
