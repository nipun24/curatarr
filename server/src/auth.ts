import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.ts';
import { hashPassword, randomToken, sha256, verifyPassword } from './crypto.ts';
import { all, get, now, run, tx } from './db.ts';

export interface User {
  id: number; username: string; display_name: string; email: string | null; role: 'admin' | 'user';
  disabled: number; password_hash: string | null; api_key_hash: string | null; country: string | null; calendar_token: string | null; created_at: string;
}
declare module 'fastify' { interface FastifyRequest { user: User | null; viaApiKey: boolean } }

export class AppError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const COOKIE = 'curatarr_session';
const DAYS = 30;
const expiry = () => new Date(Date.now() + DAYS * 86400_000).toISOString();

export const isSecure = (req: FastifyRequest) => (config.publicUrl ? config.publicUrl.startsWith('https:') : req.protocol === 'https');
export const baseUrl = (req: FastifyRequest) => config.publicUrl ?? `${req.protocol}://${req.host}`;

export function startSession(req: FastifyRequest, reply: FastifyReply, userId: number) {
  const token = randomToken();
  run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sha256(token), userId, now(), expiry());
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: isSecure(req), maxAge: DAYS * 86400 });
}

export function endSession(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[COOKIE];
  if (token) run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  reply.clearCookie(COOKIE, { path: '/' });
}

export function identify(req: FastifyRequest): { user: User | null; viaApiKey: boolean } {
  const key = req.headers['x-api-key'];
  if (typeof key === 'string' && key) {
    return { user: get<User>('SELECT * FROM users WHERE api_key_hash = ? AND disabled = 0', sha256(key)) ?? null, viaApiKey: true };
  }
  const token = req.cookies[COOKIE];
  if (!token) return { user: null, viaApiKey: false };
  const hash = sha256(token);
  const row = get<User & { expires_at: string }>('SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0', hash, now());
  if (!row) return { user: null, viaApiKey: false };
  if (Date.parse(row.expires_at) < Date.now() + (DAYS - 1) * 86400_000) run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', expiry(), hash);
  return { user: row, viaApiKey: false };
}

export const requireUser = async (req: FastifyRequest) => { if (!req.user) throw new AppError(401, 'Sign in to continue'); };
export const requireAdmin = async (req: FastifyRequest) => {
  if (!req.user) throw new AppError(401, 'Sign in to continue');
  if (req.user.role !== 'admin') throw new AppError(403, 'Only an administrator can do that');
};

export const userCount = () => get<{ n: number }>('SELECT count(*) n FROM users')!.n;

export function createUser(u: { username: string; displayName?: string; email?: string | null; passwordHash?: string | null; role: 'admin' | 'user' }) {
  if (get('SELECT 1 FROM users WHERE username = ?', u.username)) throw new AppError(409, `The username "${u.username}" is taken`);
  const r = run('INSERT INTO users (username, display_name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    u.username, u.displayName || u.username, u.email ?? null, u.passwordHash ?? null, u.role, now());
  return get<User>('SELECT * FROM users WHERE id = ?', r.lastInsertRowid)!;
}

/** Creates the first account. The check and insert share a transaction so two requests cannot both win. */
export async function setupAdmin(username: string, password: string) {
  const passwordHash = await hashPassword(password);
  return tx(() => {
    if (userCount() > 0) throw new AppError(409, 'Setup has already been completed');
    return createUser({ username, passwordHash, role: 'admin' });
  });
}

let dummy: Promise<string> | undefined;
export async function checkLogin(username: string, password: string) {
  const u = get<User>('SELECT * FROM users WHERE username = ?', username);
  // Always do the hashing work, so response time does not reveal which usernames exist.
  const ok = await verifyPassword(password, u?.password_hash ?? (await (dummy ??= hashPassword(randomToken()))));
  if (!u || !u.password_hash || !ok || u.disabled) throw new AppError(401, 'Wrong username or password');
  return u;
}

export async function setPassword(userId: number, password: string, keepToken?: string) {
  run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(password), userId);
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?', userId, keepToken ? sha256(keepToken) : null);
}
export const sessionToken = (req: FastifyRequest) => req.cookies[COOKIE];

/** Refuses any change that would leave the server without a working administrator. */
export function assertAdminRemains(excluding: number) {
  if (!all('SELECT 1 FROM users WHERE role = ? AND disabled = 0 AND id <> ? LIMIT 1', 'admin', excluding).length) {
    throw new AppError(409, 'There must be at least one active administrator');
  }
}

export const publicUser = (u: User) => ({
  id: u.id, username: u.username, displayName: u.display_name, email: u.email, role: u.role,
  disabled: !!u.disabled, hasPassword: !!u.password_hash, hasApiKey: !!u.api_key_hash, country: u.country ?? 'US', createdAt: u.created_at,
});
