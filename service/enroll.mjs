// Capture + persist into THIS machine's store. Used by the CLI and by any on-host enrollment.
// The pure browser capture lives in capture.mjs (no DB / no key) so it can also run on a user's own laptop.
import { captureSession } from './capture.mjs';
import { upsertUser, saveJar } from './store.mjs';

export { captureSession };

export async function enrollInteractive({ slack_id = 'local', headless = false, timeoutMs = 5 * 60_000 } = {}) {
  const s = await captureSession({ headless, timeoutMs });
  upsertUser({ slack_id, employee_id: s.employee_id, name: s.name, csrf_name: s.csrf_name, user_agent: s.user_agent, status: 'active' });
  saveJar(slack_id, s.jar);
  return { slack_id, employee_id: s.employee_id, name: s.name, csrf_name: s.csrf_name, cookieCount: Object.keys(s.jar).length };
}
