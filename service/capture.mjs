// Pure Darwinbox login capture: open a real browser, let the human sign in (Turnstile + OTP handled natively),
// return the session. NO database, NO encryption key, NO node:sqlite — so this runs on a user's OWN laptop and the
// result is shipped to the server. HttpOnly cookies are read via Playwright's context.cookies().
import { chromium } from 'playwright';
import { BASE, UA_DEFAULT as UA } from './config.mjs';

// The CSRF cookie: a random-named cookie whose (url-encoded) value ends in == , not session/analytics/remember-me.
const IGNORE = /^(session|language|__cf_bm|chatbot_token)$|^_CO|^[a-f0-9]{32}$/i;
const findCsrfName = (jar) => Object.keys(jar).find((k) => !IGNORE.test(k) && /(%3D%3D|==)$/.test(jar[k]));

export async function captureSession({ headless = false, timeoutMs = 5 * 60_000 } = {}) {
  const browser = await chromium.launch({ headless });
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`${BASE}/user/login`, { waitUntil: 'domcontentloaded' });
    console.log('Sign in in the browser window (enable "Remember me"). Waiting up to 5 min…');

    // Logged in once we leave the login/OTP pages and the dashboard title is no longer "…: Login".
    await page.waitForFunction(
      () => !/\/user\/login|\/otpauth/.test(location.href) && !/:\s*Login\s*$/.test(document.title),
      { timeout: timeoutMs },
    );
    await page.waitForTimeout(1500); // let the session settle / cookies land

    const cookies = await ctx.cookies();
    const jar = {};
    for (const c of cookies) if (/darwinbox\.in$/.test(c.domain.replace(/^\./, ''))) jar[c.name] = c.value;

    const menu = await page.evaluate(async () =>
      (await (await fetch('/Commondata/menu?&version=v2', { credentials: 'include' })).json())
    );
    const u = menu?.right_corner?.user_details || {};
    const employee_id = u.user_id;
    const name = u.fullname;
    const csrf_name = findCsrfName(jar);

    if (!employee_id) throw new Error('could not read employee user_id from /Commondata/menu — are you fully logged in?');
    if (!csrf_name) throw new Error('could not find the CSRF cookie in the jar — login may be incomplete');

    return { employee_id, name, csrf_name, user_agent: UA, jar };
  } finally {
    await ctx.close();
    await browser.close();
  }
}
