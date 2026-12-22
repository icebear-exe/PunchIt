// AES-256-GCM encryption for cookie jars at rest.
// Key: PUNCHIT_ENC_KEY, a base64 of exactly 32 random bytes. Generate once with:
//   openssl rand -base64 32
// Losing the key means every stored session must be re-enrolled; it is NOT recoverable.
import crypto from 'node:crypto';

// Resolved lazily: importing the store in a keyless context (e.g. the local enroll helper) must not crash.
// The key is only required when something actually encrypts/decrypts — i.e. on the server.
let _key = null;
function KEY() {
  if (_key) return _key;
  const b = process.env.PUNCHIT_ENC_KEY;
  if (!b) throw new Error('PUNCHIT_ENC_KEY missing in .env (base64 of 32 bytes: `openssl rand -base64 32`)');
  const k = Buffer.from(b, 'base64');
  if (k.length !== 32) throw new Error(`PUNCHIT_ENC_KEY must decode to 32 bytes, got ${k.length}`);
  return (_key = k);
}

// Returns base64 of: iv(12) | authTag(16) | ciphertext.
export function encrypt(plaintext) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY(), iv);
  const enc = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

export function decrypt(b64) {
  const buf = Buffer.from(b64, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}
