// One-off admin helper: capture your Darwinbox session locally and write it to session.json.
// A browser window opens — sign in with "Remember me" ON. Nothing is sent anywhere;
// the file stays on this machine until you hand it to the server.
import { writeFileSync } from 'node:fs';
import { captureSession } from './service/capture.mjs';

const s = await captureSession({ headless: false, timeoutMs: 5 * 60_000 });
writeFileSync(new URL('./session.json', import.meta.url), JSON.stringify(s));
console.log(`\n✅ captured ${s.name} (${s.employee_id}) → session.json`);
process.exit(0);
