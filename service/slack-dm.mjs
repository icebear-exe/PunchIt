// Tiny DM helper used by the scheduler (and anywhere outside a Bolt event). Opens an IM and posts.
// The 'local' CLI user has no Slack id — for it we just log to the console instead of DMing.
import { WebClient } from '@slack/web-api';

let _client = null;
const client = () => (_client ??= new WebClient(process.env.SLACK_BOT_TOKEN));

export async function dmUser(slackUserId, text) {
  if (!slackUserId || slackUserId === 'local' || !process.env.SLACK_BOT_TOKEN) {
    console.log(`[dm→${slackUserId}] ${text}`);
    return;
  }
  const open = await client().conversations.open({ users: slackUserId });
  await client().chat.postMessage({ channel: open.channel.id, text });
}
