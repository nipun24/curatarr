import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as auth from '../auth.ts';
import { AppError, publicUser, requireAdmin, requireUser, type User } from '../auth.ts';
import { hashPassword, randomToken, sha256, verifyPassword } from '../crypto.ts';
import { all, get, run } from '../db.ts';
import { beginLogin, finishLogin, localLoginAllowed, oidcEnabled } from '../oidc.ts';
import { getSettings } from '../settings.ts';
import { setSuggestions, suggestionState } from '../suggest.ts';
import { idOf, parse } from './util.ts';

const Username = z.string().trim().min(2, 'Use at least 2 characters').max(40).regex(/^[\p{L}\p{N}._-]+$/u, 'Use letters, numbers, dots, dashes or underscores');
const Password = z.string().min(10, 'Use at least 10 characters').max(200);
const slow = { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } };

export default async function (app: FastifyInstance) {
  app.get('/auth/state', async (req) => ({
    user: req.user && publicUser(req.user), needsSetup: auth.userCount() === 0,
    oidc: oidcEnabled() ? { name: getSettings('oidc').name } : null, localLogin: localLoginAllowed(),
  }));
  app.post('/auth/setup', slow, async (req, reply) => {
    const b = parse(z.object({ username: Username, password: Password }), req.body);
    const u = await auth.setupAdmin(b.username, b.password);
    auth.startSession(req, reply, u.id);
    return publicUser(u);
  });
  app.post('/auth/login', slow, async (req, reply) => {
    if (!localLoginAllowed()) throw new AppError(403, 'Password sign-in is turned off. Use single sign-on.');
    const b = parse(z.object({ username: z.string().max(100), password: z.string().max(200) }), req.body);
    const u = await auth.checkLogin(b.username.trim(), b.password);
    auth.startSession(req, reply, u.id);
    return publicUser(u);
  });
  app.post('/auth/logout', async (req, reply) => { auth.endSession(req, reply); return { ok: true }; });
  app.get('/auth/oidc/login', { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } }, (req, reply) => beginLogin(req, reply));
  app.get('/auth/oidc/link', { preHandler: requireUser }, (req, reply) => beginLogin(req, reply, req.user!.id));
  app.get('/auth/oidc/callback', (req, reply) => finishLogin(req, reply));

  app.get('/me', { preHandler: requireUser }, async (req) => ({
    ...publicUser(req.user!), identities: all('SELECT issuer, created_at createdAt FROM identities WHERE user_id = ?', req.user!.id), ...suggestionState(req.user!.id),
  }));
  app.patch('/me', { preHandler: requireUser }, async (req) => {
    const b = parse(z.object({ displayName: z.string().trim().min(1).max(60), suggestions: z.boolean(), country: z.string().regex(/^[A-Z]{2}$/) }).partial(), req.body);
    if (b.displayName !== undefined) run('UPDATE users SET display_name = ? WHERE id = ?', b.displayName, req.user!.id);
    if (b.country !== undefined) run('UPDATE users SET country = ? WHERE id = ?', b.country, req.user!.id);
    if (b.suggestions !== undefined) setSuggestions(req.user!.id, b.suggestions);
    return { ok: true };
  });
  app.delete('/me/rejected', { preHandler: requireUser }, async (req) => { for (const t of ['rejected_titles', 'suggestion_views']) run(`DELETE FROM ${t} WHERE user_id = ?`, req.user!.id); return { ok: true }; });
  app.post('/me/password', { preHandler: requireUser, ...slow }, async (req) => {
    const b = parse(z.object({ current: z.string().max(200).default(''), password: Password }), req.body);
    const u = req.user!;
    if (req.viaApiKey) throw new AppError(403, 'Sign in to change your password');
    if (u.password_hash && !(await verifyPassword(b.current, u.password_hash))) throw new AppError(400, 'Your current password is wrong');
    await auth.setPassword(u.id, b.password, auth.sessionToken(req));
    return { ok: true };
  });
  app.post('/me/api-key', { preHandler: requireUser }, async (req) => {
    const key = randomToken(24);
    run('UPDATE users SET api_key_hash = ? WHERE id = ?', sha256(key), req.user!.id);
    return { key };
  });
  app.delete('/me/api-key', { preHandler: requireUser }, async (req) => { run('UPDATE users SET api_key_hash = NULL WHERE id = ?', req.user!.id); return { ok: true }; });

  app.get('/users', { preHandler: requireAdmin }, async () => all<User>('SELECT * FROM users ORDER BY id').map(publicUser));
  app.post('/users', { preHandler: requireAdmin }, async (req) => {
    const b = parse(z.object({ username: Username, password: Password, role: z.enum(['admin', 'user']).default('user') }), req.body);
    return publicUser(auth.createUser({ username: b.username, passwordHash: await hashPassword(b.password), role: b.role }));
  });
  app.patch('/users/:id', { preHandler: requireAdmin }, async (req) => {
    const id = idOf(req.params);
    const b = parse(z.object({ role: z.enum(['admin', 'user']).optional(), disabled: z.boolean().optional(), password: Password.optional() }), req.body);
    if (!get('SELECT 1 FROM users WHERE id = ?', id)) throw new AppError(404, 'That user does not exist');
    if (b.role === 'user' || b.disabled) auth.assertAdminRemains(id);
    if (b.role) run('UPDATE users SET role = ? WHERE id = ?', b.role, id);
    if (b.disabled !== undefined) { run('UPDATE users SET disabled = ? WHERE id = ?', +b.disabled, id); if (b.disabled) run('DELETE FROM sessions WHERE user_id = ?', id); }
    if (b.password) await auth.setPassword(id, b.password);
    return { ok: true };
  });
  app.delete('/users/:id', { preHandler: requireAdmin }, async (req) => {
    const id = idOf(req.params);
    if (id === req.user!.id) throw new AppError(409, 'You cannot delete your own account');
    auth.assertAdminRemains(id);
    run('DELETE FROM users WHERE id = ?', id);
    return { ok: true };
  });
}
