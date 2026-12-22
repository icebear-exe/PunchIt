// Verifies GMAIL_USER / GMAIL_APP_PASSWORD work over IMAP, without printing any mail content.
//   node check-gmail.mjs
import 'dotenv/config';
import { ImapFlow } from 'imapflow';

const { GMAIL_USER, GMAIL_APP_PASSWORD } = process.env;
if (!GMAIL_USER || !GMAIL_APP_PASSWORD) { console.error('GMAIL_USER / GMAIL_APP_PASSWORD missing in .env'); process.exit(1); }

const c = new ImapFlow({
  host: 'imap.gmail.com', port: 993, secure: true, logger: false,
  auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD.replace(/\s+/g, '') },
  connectionTimeout: 20_000, greetingTimeout: 15_000,
});
c.on('error', () => {});
try {
  await c.connect();
  const lock = await c.getMailboxLock('INBOX');
  try {
    const hits = await c.search({ subject: 'Unrecognized Login', since: new Date(Date.now() - 2 * 86_400_000) });
    console.log(`OK: logged in to Gmail as ${GMAIL_USER.replace(/(.).*(@.*)/, '$1***$2')}`);
    console.log(`Found ${hits.length} "Unrecognized Login" email(s) in the last 2 days (the bot only reads the OTP from emails like these).`);
  } finally { lock.release(); }
} catch (e) {
  console.error('FAILED:', e.authenticationFailed
    ? 'Gmail rejected the login. Check GMAIL_USER, that the app password is current (no spaces needed), and that IMAP is enabled in Gmail settings.'
    : `${e.code ?? ''} ${e.message}`);
  process.exitCode = 1;
} finally { await c.logout().catch(() => {}); }
