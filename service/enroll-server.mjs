// Direct-to-server enrollment (Option B, zero manual upload).
//
// Flow:  user DMs `login` → bot replies with a one-time link + a one-line command to run on ANY machine with a
// screen (their own laptop). That command (service/enroll-local.mjs) opens the Darwinbox login locally, captures the
// session, and POSTs it to  /enroll/submit?token=…  here. This server (running on the headless EC2 box) validates
// the one-time token and saves the session straight into /var/lib/punchit — nothing to scp, ever.
//
// The browser never runs on this host, so this works fine headless. The one-time token (UUID, single-use, 15-min)
// authorizes the submit and binds it to the right Slack user. Serve this behind HTTPS in production — the POST body
// carries live session cookies.
import http from 'node:http';
import { consumeEnrollToken, upsertUser, saveJar } from './store.mjs';

const PORT = Number(process.env.ENROLL_PORT || 8787);
const BASEURL = (process.env.ENROLL_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const MAX_BODY = 512 * 1024; // session jars are a few KB; cap generously

let server = null;
let _onEnrolled = () => {};
export const setEnrollCallback = (fn) => { _onEnrolled = fn; };
export const enrollUrl = (token) => `${BASEURL}/enroll?token=${token}`;
export const submitUrl = (token) => `${BASEURL}/enroll/submit?token=${token}`;

const page = (title, body) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>${title}</title><body style="font-family:system-ui;max-width:34rem;margin:4rem auto;padding:0 1rem;color:#222">
<h2>${title}</h2>${body}</body>`;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function startEnrollServer() {
  if (server) return server;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, BASEURL);
    const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

    // Receive a captured session from the local helper and save it under the token's Slack user.
    if (req.method === 'POST' && url.pathname === '/enroll/submit') {
      const slack_id = consumeEnrollToken(url.searchParams.get('token'));
      if (!slack_id) return json(400, { ok: false, error: 'invalid or expired token — DM the bot *login* for a fresh one' });
      let s;
      try { s = JSON.parse(await readBody(req)); } catch { return json(400, { ok: false, error: 'bad payload' }); }
      if (!s || !s.employee_id || !s.csrf_name || !s.jar || typeof s.jar !== 'object') {
        return json(400, { ok: false, error: 'incomplete session (login may not have finished)' });
      }
      upsertUser({ slack_id, employee_id: s.employee_id, name: s.name, csrf_name: s.csrf_name, user_agent: s.user_agent, status: 'active' });
      saveJar(slack_id, s.jar);
      json(200, { ok: true });
      try { await _onEnrolled(slack_id, { employee_id: s.employee_id, name: s.name }); } catch (e) { console.error('enroll callback:', e.message); }
      return;
    }

    // Friendly instructions page (fallback — the bot DM already contains the command).
    if (url.pathname === '/enroll') {
      const token = url.searchParams.get('token') || '';
      return res.end(page('Connect your Darwinbox account', `
        <p>On a computer <b>with a screen</b> (your laptop), in the <code>punchit</code> folder, run:</p>
        <pre style="background:#f4f4f5;padding:1rem;border-radius:8px;overflow:auto">node service/enroll-local.mjs "${enrollUrl(token)}"</pre>
        <p>A browser opens → sign in with <b>Remember me ON</b> → the session is sent straight to the server. Your password is never stored. The bot will DM you when you're connected. 🎉</p>`));
    }

    res.writeHead(404); res.end('Not found');
  });
  server.listen(PORT, () => console.log(`enroll server on ${BASEURL}`));
  return server;
}
