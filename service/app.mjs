// The Slack bot (Socket Mode — no public URL needed). DM-only: it never joins or reads any channel. Jobs:
//   1. Handle DM commands: login, status, leaves, pause, resume, help (+ admin: allow/revoke/who).
//   2. /addleave → a calendar modal for picking days off.
//   3. /login → hand off to the hosted browser enrollment, then DM the welcome.
// Only the admin and allow-listed users get ANY response; everyone else is ignored.
//
// Run:  node service/app.mjs    (needs SLACK_BOT_TOKEN, SLACK_APP_TOKEN, PUNCHIT_ADMIN in .env)
import 'dotenv/config';
import boltPkg from '@slack/bolt';
import { getUser, setStatus, addLeave, removeLeave, listLeaves, createEnrollToken,
  isAllowlisted, addAllowed, removeAllowed, listAllowed } from './store.mjs';
import { getClockState, punch } from './darwin.mjs';
import { msg } from './messages.mjs';
import { startEnrollServer, setEnrollCallback, enrollUrl } from './enroll-server.mjs';
import { _internals } from './leave.mjs';

const { App } = boltPkg;
const ADMIN = process.env.PUNCHIT_ADMIN;                       // your Slack user id — the only admin
const isAllowed = (id) => !!ADMIN && (id === ADMIN || isAllowlisted(id));
const mentionId = (t) => (t.match(/<@([A-Z0-9]+)/) || [])[1];    // "<@U123|name>" → "U123"
const addDaysISO = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const fmtDay = (ymd) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  .format(new Date(`${ymd}T12:00:00Z`));
const today = () => _internals.todayYMD(new Date());

const HELP = [
  '👋 *punchit* — I clock you in/out automatically on working days.',
  '',
  '*login* — connect (or reconnect) your Darwinbox account',
  '*status* — am I clocked in or out right now?',
  '*leaves* — show your upcoming skipped days',
  '*/addleave* — pick days on a calendar to skip (if a message got missed)',
  '*pause* / *resume* — stop / restart auto-punching',
  '',
  'Everything happens right here in DM — I never read or post in any channel.',
].join('\n');

export function buildApp() {
  const app = new App({
    token: process.env.SLACK_BOT_TOKEN,
    appToken: process.env.SLACK_APP_TOKEN,
    socketMode: true,
  });

  // When a hosted enrollment finishes, DM the person the welcome (or the error).
  setEnrollCallback(async (slack_id, result) => {
    try {
      if (result.error) return dmById(app, slack_id, `⚠️ Login didn't complete: ${result.error}. Message *login* to try again.`);
      await dmById(app, slack_id, msg.enrolled(result));
    } catch (e) { console.error('enroll callback DM failed:', e.message); }
  });

  // DM-only. The bot never reads or joins any channel — leave is entered through the /addleave calendar.
  app.message(async ({ message }) => {
    if (message.subtype || message.bot_id) return;
    if (message.channel_type === 'im') return handleDM(app, message);
  });

  // /addleave → a little calendar modal, for days a message didn't capture (or that were never posted).
  app.command('/addleave', async ({ ack, body, client }) => {
    await ack();
    if (!isAllowed(body.user_id)) return;        // silent for non-approved users
    await client.views.open({ trigger_id: body.trigger_id, view: leaveModal() });
  });

  app.view('leave_submit', async ({ ack, body }) => {
    await ack();
    const uid = body.user.id;
    if (!isAllowed(uid)) return;
    const v = body.view.state.values;
    const from = v.from_block?.from?.selected_date;
    const to = v.to_block?.to?.selected_date;
    if (!from) return;
    const days = [];
    if (to && to >= from) { let d = from, g = 0; while (d <= to && g++ < 90) { days.push(d); d = addDaysISO(d, 1); } }
    else days.push(from);
    for (const d of days) addLeave(uid, d, 'slash:/addleave');
    await dmById(app, uid, msg.leaveConfirmed({ name: getUser(uid)?.name, days: days.map(fmtDay) }));
  });

  return app;
}

function leaveModal() {
  return {
    type: 'modal',
    callback_id: 'leave_submit',
    title: { type: 'plain_text', text: 'Mark leave' },
    submit: { type: 'plain_text', text: 'Save' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: 'Pick the day(s) I should *skip punching*. For a single day, set only the first date.' } },
      { type: 'input', block_id: 'from_block', label: { type: 'plain_text', text: 'From (or single day)' }, element: { type: 'datepicker', action_id: 'from' } },
      { type: 'input', optional: true, block_id: 'to_block', label: { type: 'plain_text', text: 'To (optional — for a range)' }, element: { type: 'datepicker', action_id: 'to' } },
    ],
  };
}

async function handleDM(app, message) {
  const text = (message.text || '').trim();
  const low = text.toLowerCase();
  const reply = (t) => dmById(app, message.user, t);

  // ── Access control: anyone not approved by the admin gets NO response at all. ──
  if (!isAllowed(message.user)) return;

  // ── Admin-only commands (only the configured admin) ──
  if (message.user === ADMIN) {
    if (/^allow\b/.test(low)) {
      const id = mentionId(text);
      if (!id) return reply('Usage: *allow @user*');
      addAllowed(id, ADMIN);
      return reply(`✅ <@${id}> can now use the bot. Tell them to DM me *login* to connect.`);
    }
    if (/^revoke\b/.test(low)) {
      const id = mentionId(text);
      if (!id) return reply('Usage: *revoke @user*');
      removeAllowed(id); setStatus(id, 'paused');
      return reply(`🚫 Revoked <@${id}> — they can no longer use the bot and won't be punched.`);
    }
    if (/^who\b/.test(low)) {
      const l = listAllowed();
      return reply(`👑 Admin: <@${ADMIN}>\n${l.length ? `Allowed:\n${l.map((x) => `• <@${x}>`).join('\n')}` : '(no one else allowed yet — use *allow @user*)'}`);
    }
    // Hidden post-deploy smoke test — forces a real punch right now, bypassing weekend/holiday/leave checks. Admin only.
    if (/^(force|test)\b/.test(low)) {
      const m = low.match(/\b(in|out)\b/);
      if (!m) return reply('🧪 Usage: *force in* / *force out* — fires a real punch now (skips the weekend/holiday/leave checks). Tip: do *force out* then *force in* for a net-zero test.');
      const want = m[1];
      const me = getUser(ADMIN);
      if (!me) return reply('🧪 You\'re not connected yet — send *login* first, then try *force in*.');
      const r = await punch(me, want);
      return reply(`🧪 *force ${want}* →\n\`\`\`${JSON.stringify(r, null, 2)}\`\`\``);
    }
  }

  const u = getUser(message.user);
  if (!low || /^(help|hi|hello|start)\b/.test(low)) return reply(HELP);

  if (/^(login|enroll|connect|reconnect)\b/.test(low)) {
    startEnrollServer();
    const token = createEnrollToken(message.user);
    return reply([
      '🔐 *Connect your Darwinbox account* — one-time, ~30 seconds.',
      '',
      'On your laptop, open a terminal (needs *Node.js* installed) and run:',
      '```',
      `npx -y punchit-enroll "${enrollUrl(token)}"`,
      '```',
      'A browser opens → sign in with *Remember me ON* (enter the OTP if asked) → the session is sent straight to the server. I never see your password. (First run fetches a small helper, so give it a minute.) I\'ll DM you the moment you\'re connected. 🎉',
      '',
      '_Link expires in 15 minutes — just send *login* again for a fresh one._',
    ].join('\n'));
  }

  if (!u) return reply(`You're not connected yet. Send *login* to link your Darwinbox account.`);

  if (/^status\b/.test(low)) {
    const st = await getClockState(u);
    return reply(!st.alive ? msg.sessionDead({ name: u.name }) : st.state === 'in' ? '🟢 You\'re clocked *in* right now.' : '🔴 You\'re clocked *out* right now.');
  }
  if (/^pause\b/.test(low)) { setStatus(u.slack_id, 'paused'); return reply('⏸️ Paused — I won\'t punch until you send *resume*.'); }
  if (/^resume\b/.test(low)) { setStatus(u.slack_id, 'active'); return reply('▶️ Resumed — I\'ll punch on the next scheduled run.'); }
  if (/^leaves?\b/.test(low)) {
    const days = listLeaves(u.slack_id, today());
    return reply(days.length ? `🏖️ Upcoming days I'll skip:\n${days.map((d) => `• ${fmtDay(d)}`).join('\n')}` : 'No upcoming leave days on record. Use */addleave* to pick days.');
  }
  if (/^undo\b/.test(low)) {
    // "undo 24 Dec" → remove any leave day whose friendly form matches
    const days = listLeaves(u.slack_id, today());
    const target = days.find((d) => fmtDay(d).toLowerCase() === low.replace(/^undo\s+/, '').trim());
    if (target) { removeLeave(u.slack_id, target); return reply(`✅ Removed ${fmtDay(target)} — I'll punch normally that day.`); }
    return reply('Couldn\'t find that day. Send *leaves* to see the exact dates, then *undo <date>*.');
  }
  return reply(HELP);
}

async function dmById(app, slackUserId, text) {
  const open = await app.client.conversations.open({ users: slackUserId });
  await app.client.chat.postMessage({ channel: open.channel.id, text });
}

// Start only when run directly with tokens present.
const isMain = process.argv[1] && process.argv[1].endsWith('app.mjs');
if (isMain) {
  if (!process.env.SLACK_BOT_TOKEN || !process.env.SLACK_APP_TOKEN) {
    console.error('Missing SLACK_BOT_TOKEN / SLACK_APP_TOKEN in .env — see .env.example.');
    process.exit(1);
  }
  const app = buildApp();
  startEnrollServer();
  await app.start();
  console.log('⚡️ punchit is running (Socket Mode). DM + /addleave only — no channels.');
}
