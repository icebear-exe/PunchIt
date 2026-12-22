// Pure-requests Darwinbox clock core. No browser. Works off a saved cookie jar (seeded by enrollment).
// Verified live: the clock API needs only the session cookies + a CSRF token from /Commondata/getCSRF.
// Login is NOT done here (it is Turnstile/RSA/fingerprint gated — a real browser does it at enrollment).
import { saveJar, markPunched, setStatus } from './store.mjs';
import { BASE, UA_DEFAULT } from './config.mjs';

export { BASE };

// Cookie values are stored exactly as the server/browser set them (already URL-encoded), so send verbatim.
const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

// Merge any Set-Cookie from a response back into the jar. This is what keeps `session` fresh and slides the
// 7-day remember-me forward, so a user who punches regularly never needs to re-enroll.
function applySetCookies(jar, res) {
  const list = res.headers.getSetCookie?.() ?? [];
  for (const line of list) {
    const pair = line.split(';')[0];
    const i = pair.indexOf('=');
    if (i < 0) continue;
    const name = pair.slice(0, i).trim();
    const val = pair.slice(i + 1).trim();
    if (!name) continue;
    if (val === '' || /^deleted$/i.test(val)) delete jar[name]; // server-expired cookie
    else jar[name] = val;
  }
}

async function req(user, pathUrl, opts = {}) {
  const headers = {
    'User-Agent': user.user_agent || UA_DEFAULT,
    Cookie: cookieHeader(user.jar),
    Accept: 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
    ...(opts.headers || {}),
  };
  const res = await fetch(BASE + pathUrl, { ...opts, headers, redirect: 'manual' });
  applySetCookies(user.jar, res);
  return res;
}

// 'in' = currently clocked in (button says Clockout), 'out' = clocked out. { alive:false } = session expired.
export async function getClockState(user) {
  const res = await req(user, '/Commondata/menu?&version=v2');
  if (res.status === 401 || (res.status >= 300 && res.status < 400)) return { alive: false };
  const j = await res.json().catch(() => null);
  const text = j?.clock_options?.text;
  if (!text) return { alive: false };
  return { alive: true, state: text.toLowerCase() === 'clockout' ? 'in' : 'out', clock: j.clock_options };
}

export async function getCSRF(user) {
  const j = await (await req(user, '/Commondata/getCSRF')).json();
  return j.data;
}

// Toggle to the wanted state. Persists the (renewed) jar after the call. want: 'in' | 'out'.
// NOTE: the server enforces a 60s cooldown between actions — never call twice inside a minute.
export async function punch(user, want) {
  const st = await getClockState(user);
  if (!st.alive) { setStatus(user.slack_id, 'needs_relogin'); return { ok: false, reason: 'session_dead' }; }
  if (st.state === want) { saveJar(user.slack_id, user.jar); return { ok: true, changed: false, state: st.state }; }

  const token = await getCSRF(user);
  const body = JSON.stringify({ user_id: user.employee_id, [user.csrf_name]: token });
  const res = await req(user, '/attendance/attendance/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE, Referer: `${BASE}/ms/db/home` },
    body,
  });
  const j = await res.json().catch(() => ({}));
  saveJar(user.slack_id, user.jar); // persist renewed cookies regardless of outcome

  if (j.status === 'success') { markPunched(user.slack_id); return { ok: true, changed: true, state: want, message: j.message }; }
  // e.g. "Please wait for 60 seconds" (cooldown) or a CSRF/auth failure
  return { ok: false, changed: false, reason: j.error || j.status || `http ${res.status}`, raw: j };
}
