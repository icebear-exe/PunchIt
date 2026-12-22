// One place for all notifications: Slack webhook (WEBHOOK_URL in .env) plus a local macOS notification.
// Never throws: a notification problem must not turn a good punch into a failed run.
import 'dotenv/config';
import { execFileSync } from 'node:child_process';

const ICON = { ok: ':white_check_mark:', info: ':information_source:', skip: ':palm_tree:', warn: ':warning:', fail: ':rotating_light:' };

export async function notify(level, title, detail = '') {
  const text = `${ICON[level] ?? ''} *punchit* | ${title}${detail ? `\n${detail}` : ''}`;

  const url = process.env.WEBHOOK_URL;
  if (url) {
    try {
      const host = new URL(url).host;
      // Slack and Google Chat take {text}; Discord wants {content}. Sending both is harmless to the others.
      const body = /discord/.test(host) ? { content: text.replace(/\*/g, '**') } : { text };
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
      if (!r.ok) console.error(`webhook responded ${r.status}`);
    } catch (e) { console.error('webhook failed:', e.message); }
  }

  if (process.platform === 'darwin') {
    try {
      const plain = `${title}${detail ? `: ${detail}` : ''}`.slice(0, 200);
      execFileSync('osascript', ['-e', `display notification ${JSON.stringify(plain)} with title "punchit"${level === 'fail' || level === 'warn' ? ' sound name "Basso"' : ''}`], { stdio: 'ignore' });
    } catch {}
  }
}
