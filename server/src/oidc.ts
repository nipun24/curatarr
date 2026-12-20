import type { FastifyReply, FastifyRequest } from 'fastify';
import * as client from 'openid-client';
import { AppError, baseUrl, createUser, isSecure, startSession, userCount, type User } from './auth.ts';
import { decrypt, encrypt } from './crypto.ts';
import { get, now, run, tx } from './db.ts';
import { errText, log } from './log.ts';
import { getSettings } from './settings.ts';

const COOKIE = 'curatarr_oidc';
let cached: { key: string; conf: client.Configuration; at: number } | undefined;

export const oidcEnabled = () => { const s = getSettings('oidc'); return !!(s.issuer && s.clientId); };
/** Local login can only be switched off while single sign-on is configured. */
export const localLoginAllowed = () => !(oidcEnabled() && getSettings('oidc').disableLocalLogin);

export async function discover(s = getSettings('oidc')) {
  const key = JSON.stringify([s.issuer, s.clientId, s.clientSecret]);
  if (cached?.key === key && Date.now() - cached.at < 3600_000) return cached.conf;
  const issuer = new URL(s.issuer);
  const conf = await client.discovery(issuer, s.clientId, s.clientSecret || undefined, s.clientSecret ? undefined : client.None(), {
    execute: issuer.protocol === 'http:' ? [client.allowInsecureRequests] : [], timeout: 10,
  });
  cached = { key, conf, at: Date.now() };
  return conf;
}

const redirectUri = (req: FastifyRequest) => `${baseUrl(req)}/api/v1/auth/oidc/callback`;

export async function beginLogin(req: FastifyRequest, reply: FastifyReply, linkUserId?: number) {
  if (!oidcEnabled()) throw new AppError(404, 'Single sign-on is not configured');
  const conf = await discover();
  const verifier = client.randomPKCECodeVerifier();
  const state = client.randomState();
  const nonce = client.randomNonce();
  const url = client.buildAuthorizationUrl(conf, {
    redirect_uri: redirectUri(req), scope: getSettings('oidc').scopes, state, nonce,
    code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
  });
  reply.setCookie(COOKIE, encrypt(JSON.stringify({ verifier, state, nonce, linkUserId, exp: Date.now() + 600_000 })), {
    path: '/api/v1/auth/oidc', httpOnly: true, sameSite: 'lax', secure: isSecure(req), maxAge: 600,
  });
  return reply.redirect(url.href);
}

const inGroup = (claims: Record<string, unknown>, group: string) => {
  const g = claims.groups ?? claims.roles;
  return Array.isArray(g) ? g.includes(group) : g === group;
};

export async function finishLogin(req: FastifyRequest, reply: FastifyReply) {
  const fail = (msg: string) => reply.redirect(`/login?error=${encodeURIComponent(msg)}`);
  const raw = req.cookies[COOKIE];
  reply.clearCookie(COOKIE, { path: '/api/v1/auth/oidc' });
  if (!raw) return fail('The sign-in attempt expired. Try again.');
  try {
    const flow = JSON.parse(decrypt(raw)) as { verifier: string; state: string; nonce: string; linkUserId?: number; exp: number };
    if (flow.exp < Date.now()) return fail('The sign-in attempt expired. Try again.');
    const s = getSettings('oidc');
    const conf = await discover(s);
    const current = new URL(redirectUri(req) + new URL(req.url, 'http://x').search);
    const tokens = await client.authorizationCodeGrant(conf, current, {
      pkceCodeVerifier: flow.verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true,
    });
    const id = tokens.claims()!;
    let claims: Record<string, unknown> = { ...id };
    if (conf.serverMetadata().userinfo_endpoint) {
      claims = { ...claims, ...(await client.fetchUserInfo(conf, tokens.access_token, id.sub)) };
    }
    if (s.allowedGroup && !inGroup(claims, s.allowedGroup) && !(s.adminGroup && inGroup(claims, s.adminGroup))) {
      return fail('Your account is not in a group that may use Curatarr.');
    }
    const user = resolveUser(id.iss, id.sub, claims, flow.linkUserId, req.user);
    if (user.disabled) return fail('This account is disabled.');
    startSession(req, reply, user.id);
    return reply.redirect(flow.linkUserId ? '/settings/profile' : '/');
  } catch (e) {
    log.warn('Single sign-on failed', { error: errText(e) });
    return fail(e instanceof AppError ? e.message : 'Single sign-on failed. The server log has the details.');
  }
}

function resolveUser(iss: string, sub: string, claims: Record<string, unknown>, linkUserId: number | undefined, current: User | null): User {
  const s = getSettings('oidc');
  return tx(() => {
    const existing = get<User>('SELECT u.* FROM identities i JOIN users u ON u.id = i.user_id WHERE i.issuer = ? AND i.subject = ?', iss, sub);
    if (linkUserId) {
      if (current?.id !== linkUserId) throw new AppError(403, 'Sign in again before linking an account.');
      if (existing && existing.id !== linkUserId) throw new AppError(409, 'That sign-in is already linked to another user.');
      if (!existing) run('INSERT INTO identities VALUES (?, ?, ?, ?)', iss, sub, linkUserId, now());
      return current;
    }
    const role = s.adminGroup ? (inGroup(claims, s.adminGroup) ? 'admin' : 'user') : undefined;
    if (existing) {
      if (role && role !== existing.role) run('UPDATE users SET role = ? WHERE id = ?', role, existing.id);
      return existing;
    }
    const first = userCount() === 0;
    if (!s.autoCreate && !first) throw new AppError(403, 'No Curatarr account is linked to that sign-in. Ask an administrator.');
    const wanted = String(claims.preferred_username || claims.email || claims.name || 'user').split('@')[0]!.replace(/[^\p{L}\p{N}._-]/gu, '').slice(0, 40) || 'user';
    let username = wanted;
    for (let n = 2; get('SELECT 1 FROM users WHERE username = ?', username); n++) username = `${wanted}${n}`;
    const user = createUser({ username, displayName: String(claims.name || wanted), email: (claims.email as string) ?? null, role: first ? 'admin' : role ?? 'user' });
    run('INSERT INTO identities VALUES (?, ?, ?, ?)', iss, sub, user.id, now());
    return user;
  });
}
