// Small crypto helpers: link tokens (stored hashed), and encryption of stored secrets
// (Google refresh tokens, API keys) with a master key that lives outside the database.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** A random URL-safe token. 18 bytes = 144 bits, the same strength as the old booking codes. */
export function newToken(bytes = 18): string {
  return randomBytes(bytes).toString('base64url');
}

/** What we store instead of the token itself. */
export function hashToken(token: string): string {
  return createHash('sha256').update(String(token)).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** MASTER_KEY must be 32 bytes, given as base64 (openssl rand -base64 32). */
export function parseMasterKey(b64: string | undefined): Buffer {
  const key = Buffer.from(String(b64 ?? ''), 'base64');
  if (key.length !== 32) throw new Error('MASTER_KEY must be 32 bytes in base64 (create one with: openssl rand -base64 32)');
  return key;
}

const VERSION = 'v1';

/** AES-256-GCM. Output: "v1.<iv>.<tag>.<ciphertext>", all base64url. */
export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [VERSION, iv.toString('base64url'), c.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

export function decryptSecret(sealed: string, key: Buffer): string {
  const [v, iv, tag, data] = String(sealed).split('.');
  if (v !== VERSION || !iv || !tag || data === undefined) throw new Error('Unrecognised secret format');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}
