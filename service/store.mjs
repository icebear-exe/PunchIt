// SQLite store for the multi-user bot. One encrypted cookie jar per enrolled person.
// Uses Node's built-in node:sqlite (stable in Node 24+), so there is NO native dependency to compile.
// Cookie jars are encrypted (crypto.mjs); nothing else here is secret. Passwords are NEVER stored.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { encrypt, decrypt } from './crypto.mjs';

// State lives here. Set PUNCHIT_STATE_DIR to a PERSISTENT path (e.g. /var/lib/punchit) so a redeploy of the
// code never touches the DB — enrollments, cookies and leave days survive untouched. Defaults to ./state.
const DIR = process.env.PUNCHIT_STATE_DIR ? path.resolve(process.env.PUNCHIT_STATE_DIR) : path.resolve('state');
fs.mkdirSync(DIR, { recursive: true });
const DBPATH = path.join(DIR, 'punchit.db');
const db = new DatabaseSync(DBPATH);
db.exec('PRAGMA journal_mode = WAL');
try { fs.chmodSync(DBPATH, 0o600); } catch {}

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  slack_id     TEXT PRIMARY KEY,   -- Slack user id, or 'local' for the CLI test user
  employee_id  TEXT,               -- Darwinbox user_id sent in the punch body (a 7-digit number)
  name         TEXT,
  jar_enc      TEXT,               -- AES-GCM( JSON { cookieName: rawValue } )
  csrf_name    TEXT,               -- random CSRF cookie name used as the body field key
  user_agent   TEXT,
  status       TEXT DEFAULT 'active',  -- active | needs_relogin | paused
  tz           TEXT DEFAULT 'Asia/Kolkata',
  enrolled_at  INTEGER,
  last_renew   INTEGER,
  last_punch   INTEGER
);
CREATE TABLE IF NOT EXISTS leaves (
  slack_id TEXT, day TEXT,         -- day = YYYY-MM-DD (local)
  source   TEXT, created INTEGER,
  PRIMARY KEY (slack_id, day)
);
CREATE TABLE IF NOT EXISTS enroll_tokens (
  token TEXT PRIMARY KEY, slack_id TEXT, created INTEGER, used INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS allowlist (
  slack_id TEXT PRIMARY KEY, added_by TEXT, added_at INTEGER
);
`);

const nn = (v) => (v === undefined ? null : v); // node:sqlite rejects undefined
const hydrate = (row) => row && { ...row, jar: row.jar_enc ? JSON.parse(decrypt(row.jar_enc)) : {} };

export function upsertUser(u) {
  db.prepare(`
    INSERT INTO users (slack_id, employee_id, name, csrf_name, user_agent, status, enrolled_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slack_id) DO UPDATE SET
      employee_id=excluded.employee_id, name=excluded.name, csrf_name=excluded.csrf_name,
      user_agent=excluded.user_agent, status=excluded.status
  `).run(u.slack_id, nn(u.employee_id), nn(u.name), nn(u.csrf_name), nn(u.user_agent), u.status ?? 'active', u.enrolled_at ?? Date.now());
}

export const getUser = (slack_id) => hydrate(db.prepare('SELECT * FROM users WHERE slack_id=?').get(slack_id));
export const allActiveUsers = () => db.prepare("SELECT * FROM users WHERE status='active'").all().map(hydrate);

export function saveJar(slack_id, jarObj) {
  db.prepare('UPDATE users SET jar_enc=?, last_renew=? WHERE slack_id=?').run(encrypt(JSON.stringify(jarObj)), Date.now(), slack_id);
}
export const setStatus = (slack_id, status) => db.prepare('UPDATE users SET status=? WHERE slack_id=?').run(status, slack_id);
export const markPunched = (slack_id) => db.prepare('UPDATE users SET last_punch=? WHERE slack_id=?').run(Date.now(), slack_id);

// Leave days
export const addLeave = (slack_id, day, source) =>
  db.prepare('INSERT OR REPLACE INTO leaves (slack_id, day, source, created) VALUES (?,?,?,?)').run(slack_id, day, nn(source), Date.now());
export const hasLeave = (slack_id, day) => !!db.prepare('SELECT 1 FROM leaves WHERE slack_id=? AND day=?').get(slack_id, day);
export const removeLeave = (slack_id, day) => db.prepare('DELETE FROM leaves WHERE slack_id=? AND day=?').run(slack_id, day);
export const listLeaves = (slack_id, fromDay) =>
  db.prepare('SELECT day FROM leaves WHERE slack_id=? AND day>=? ORDER BY day').all(slack_id, fromDay).map((r) => r.day);

// Allowlist — only these Slack users (plus the admin, checked in app.mjs) may use the bot at all.
export const addAllowed = (slack_id, added_by) =>
  db.prepare('INSERT OR IGNORE INTO allowlist (slack_id, added_by, added_at) VALUES (?,?,?)').run(slack_id, nn(added_by), Date.now());
export const removeAllowed = (slack_id) => db.prepare('DELETE FROM allowlist WHERE slack_id=?').run(slack_id);
export const isAllowlisted = (slack_id) => !!db.prepare('SELECT 1 FROM allowlist WHERE slack_id=?').get(slack_id);
export const listAllowed = () => db.prepare('SELECT slack_id FROM allowlist ORDER BY added_at').all().map((r) => r.slack_id);

// One-time enrollment tokens (hosted handoff)
export function createEnrollToken(slack_id) {
  const token = randomUUID();
  db.prepare('INSERT INTO enroll_tokens (token, slack_id, created) VALUES (?,?,?)').run(token, slack_id, Date.now());
  return token;
}
export function consumeEnrollToken(token, maxAgeMs = 15 * 60_000) {
  const row = db.prepare('SELECT * FROM enroll_tokens WHERE token=? AND used=0').get(token);
  if (!row || Date.now() - row.created > maxAgeMs) return null;
  db.prepare('UPDATE enroll_tokens SET used=1 WHERE token=?').run(token);
  return row.slack_id;
}

export default db;
