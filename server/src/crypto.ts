import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.ts';

const scrypt = promisify(crypto.scrypt) as (p: string, s: Buffer, l: number, o: crypto.ScryptOptions) => Promise<Buffer>;
let key: Buffer | undefined;

/** Key protecting stored credentials. Taken from SECRET_KEY, or generated once into the data directory. */
export function loadKey() {
  if (config.secretKey) {
    key = crypto.createHash('sha256').update(config.secretKey).digest();
    return;
  }
  const file = path.join(config.dataDir, 'secret.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
  if (key.length !== 32) throw new Error(`${file} is corrupt: expected 64 hex characters`);
}

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key!, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}

export function decrypt(stored: string): string {
  const b = Buffer.from(stored, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key!, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  try {
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch {
    throw new Error('A stored credential could not be decrypted. SECRET_KEY or secret.key has changed; enter the credential again.');
  }
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

const N = 2 ** 15;
export async function hashPassword(password: string) {
  const salt = crypto.randomBytes(16);
  const h = await scrypt(password, salt, 32, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${salt.toString('base64')}$${h.toString('base64')}`;
}
export async function verifyPassword(password: string, stored: string) {
  const [, n, salt, hash] = stored.split('$');
  const want = Buffer.from(hash!, 'base64');
  const got = await scrypt(password, Buffer.from(salt!, 'base64'), want.length, { N: Number(n), r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(want, got);
}
