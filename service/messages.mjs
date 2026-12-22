// Friendly, human-facing messages. Shared by the CLI now and the Slack bot later, so the wording lives in ONE place.
// Light markdown (*bold*) renders in Slack and reads fine in a terminal.
//
// PRODUCT RULES (do not break):
//  1. The bot writes to a person's DM ONLY. It never reads, joins or posts in any channel.
//  2. On non-working days (leave / holiday / weekend) the bot stays SILENT — no message at all. Messages go out
//     only for a real punch (success/fail), enrollment, and a leave confirmation.

const first = (name) => (name || 'there').trim().split(/\s+/)[0];
const fmtTime = (tz = 'Asia/Kolkata', d = new Date()) =>
  new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: tz }).format(d);

export const msg = {
  // After a successful enrollment / login — confirm what's saved and what happens from now on.
  enrolled({ name, employee_id, tz = 'Asia/Kolkata' }) {
    return [
      `🎉 You're all set, ${first(name)}!`,
      ``,
      `I've securely saved your Darwinbox session (employee ID *${employee_id}*). Your password was never stored — only the login session, encrypted.`,
      ``,
      `From now on I'll handle your attendance automatically:`,
      `• 🟢 Clock you *in* every working morning`,
      `• 🔴 Clock you *out* every evening`,
      `• 🏖️ Skip weekends and company holidays`,
      `• 📅 Skip the days you choose — use the */leave* calendar and I'll pause your punches for those days`,
      ``,
      `Check in anytime with *status*. You can *pause* me or re-run *login* whenever you need. 🚀`,
    ].join('\n');
  },

  clockInOk({ name, tz }) {
    return `✅ Good morning, ${first(name)}! You're *clocked in* at ${fmtTime(tz)}. Have a great day ☀️`;
  },
  clockOutOk({ name, tz }) {
    return `👋 That's a wrap, ${first(name)}! You're *clocked out* at ${fmtTime(tz)}. See you tomorrow 🌙`;
  },
  already({ want }) {
    return want === 'in'
      ? `👍 You're already *clocked in* — nothing to do.`
      : `👍 You're already *clocked out* — nothing to do.`;
  },
  // DM sent when a leave post of theirs is detected in the channel. The bot replies in DM, NEVER in the channel.
  leaveConfirmed({ name, days }) {
    const list = Array.isArray(days) ? days.join(', ') : days;
    return `🏖️ Got it, ${first(name)} — I've marked you on leave for *${list}*. I'll skip your punches on those days. No action needed.`;
  },

  // Failure paths — always say what happened AND what (if anything) the person should do.
  cooldown() {
    return `⏳ Darwinbox only allows one punch per minute — I'll pick this up again on the next run, no action needed.`;
  },
  sessionDead({ name } = {}) {
    return `⚠️ Hi ${first(name)}, I couldn't use your Darwinbox session — it looks like it expired. Please run *login* again to reconnect (takes ~30 seconds, I'll remember it afterwards).`;
  },
  failure({ reason }) {
    return `❌ Couldn't complete that: ${reason}. I'll retry automatically on the next run — if it keeps failing, re-run *login*.`;
  },

  // Turn a punch() result into the right friendly line.
  fromPunch(result, { name, tz, want }) {
    if (result.ok && result.changed) return want === 'in' ? this.clockInOk({ name, tz }) : this.clockOutOk({ name, tz });
    if (result.ok && !result.changed) return this.already({ want });
    if (result.reason === 'session_dead') return this.sessionDead({ name });
    if (/wait.*60|60\s*second/i.test(result.reason || '')) return this.cooldown();
    return this.failure({ reason: result.reason });
  },
};
