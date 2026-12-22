// Run this on YOUR OWN computer (one with a screen) — it's the only step that needs a browser.
// The bot DMs you the exact command, e.g.:
//
//   node service/enroll-local.mjs "https://punchit.example.com/enroll?token=abc123"
//
// It opens the Darwinbox login, you sign in (Remember me ON, OTP if asked), and it sends the captured session
// STRAIGHT to the server — which saves it. Nothing is written locally; nothing to upload. Your password never leaves
// the Darwinbox page. Re-run the same command (with a fresh link) any time you need to reconnect.
import { captureSession } from './capture.mjs';

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: node service/enroll-local.mjs "<link the bot sent you>"');
  process.exit(2);
}

let submit;
try {
  const u = new URL(arg);
  u.pathname = '/enroll/submit';            // accept the /enroll link and target the submit endpoint
  submit = u;
} catch {
  console.error('That doesn\'t look like a link. Paste the full URL the bot sent (in quotes).');
  process.exit(2);
}

// Live session cookies travel in this POST — refuse plaintext to a remote host unless explicitly allowed.
const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(submit.hostname);
if (submit.protocol !== 'https:' && !isLocal && process.env.PUNCHIT_ALLOW_INSECURE !== '1') {
  console.error(`Refusing to send your session over plain HTTP to ${submit.hostname}.`);
  console.error('Serve the enroll endpoint over HTTPS (set ENROLL_BASE_URL to an https URL), or for a trusted tunnel set PUNCHIT_ALLOW_INSECURE=1.');
  process.exit(1);
}

console.log('Opening the Darwinbox login in a browser — sign in there (Remember me ON)…');
let s;
try {
  s = await captureSession({ headless: false });
} catch (e) {
  console.error('❌ Login capture failed:', e.message);
  process.exit(1);
}

console.log(`Captured the session for ${s.name || 'you'} (employee ${s.employee_id}). Sending it to the bot…`);
try {
  const res = await fetch(submit, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) });
  const j = await res.json().catch(() => ({}));
  if (res.ok && j.ok) {
    console.log('✅ Done! The bot will DM you a confirmation. You can close the browser and this window.');
  } else {
    console.error('❌ Server rejected it:', j.error || `HTTP ${res.status}`);
    process.exit(1);
  }
} catch (e) {
  console.error('❌ Could not reach the server:', e.message);
  console.error('Check the link is current and the server is reachable from here.');
  process.exit(1);
}
