import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { admin, boot, mock } from './helpers.ts';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
let person: Record<string, unknown> = { sub: 'u-1', preferred_username: 'bob', name: 'Bob', groups: ['media'] };
let nonce = '';
let badNonce = false;
const idp = await mock((r, base) => {
  if (r.url.startsWith('/.well-known/openid-configuration')) return { body: { issuer: base, authorization_endpoint: `${base}/auth`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks`, userinfo_endpoint: `${base}/me`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] } };
  if (r.url === '/jwks') return { body: { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] } };
  if (r.url === '/me') return { body: person };
  if (r.url === '/token') {
    const now = Math.floor(Date.now() / 1000);
    const input = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ iss: base, aud: 'curatarr', sub: person.sub, iat: now, exp: now + 300, nonce: badNonce ? 'wrong' : nonce })}`;
    return { body: { access_token: 'at', token_type: 'Bearer', id_token: `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}` } };
  }
  return undefined;
});
const t = await boot({ PUBLIC_URL: 'http://curatarr.test' });

const sso = async (c: ReturnType<typeof t.client>, start = 'auth/oidc/login') => {
  const r = await c.get(start);
  const u = new URL(r.headers.location as string);
  nonce = u.searchParams.get('nonce')!;
  expect(u.searchParams.get('code_challenge_method')).toBe('S256');
  expect(u.searchParams.get('redirect_uri')).toBe('http://curatarr.test/api/v1/auth/oidc/callback');
  return c.get(`auth/oidc/callback?code=abc&state=${u.searchParams.get('state')}`);
};

let alice: Awaited<ReturnType<typeof admin>>;
test('setup works once', async () => {
  expect((await t.client().get('home')).status).toBe(401);
  alice = await admin(t);
  expect((await alice.get('me')).json).toMatchObject({ username: 'alice', role: 'admin' });
  expect((await t.client().post('auth/setup', { username: 'mallory', password: 'long enough pw' })).status).toBe(409);
});

test('passwords, users and roles', async () => {
  expect((await t.client().post('auth/login', { username: 'alice', password: 'nope' })).status).toBe(401);
  expect((await alice.post('users', { username: 'carol', password: 'short' })).status).toBe(400);
  const made = await alice.post('users', { username: 'carol', password: 'carol password' });
  expect(made.status).toBe(200);
  const carol = t.client();
  expect((await carol.post('auth/login', { username: 'CAROL', password: 'carol password' })).status).toBe(200);
  for (const u of ['users', 'settings', 'arr', 'plex', 'jobs', 'system']) expect((await carol.get(u)).status, u).toBe(403);
  await alice.call('PATCH', `users/${made.json.id}`, { disabled: true });
  expect((await carol.get('me')).status).toBe(401);
});

test('the last administrator cannot be removed', async () => {
  const id = (await alice.get('me')).json.id;
  expect((await alice.call('PATCH', `users/${id}`, { role: 'user' })).status).toBe(409);
  expect((await alice.del(`users/${id}`)).status).toBe(409);
});

test('the country for age ratings belongs to the account', async () => {
  const country = async () => (await alice.get('auth/state')).json.user.country;
  expect(await country()).toBe('US');
  expect((await alice.call('PATCH', 'me', { country: 'India' })).status).toBe(400);
  expect((await alice.call('PATCH', 'me', { country: 'IN' })).status).toBe(200);
  expect(await country()).toBe('IN');
});

test('API keys work, and are stored only as a hash', async () => {
  const { key } = (await alice.post('me/api-key')).json;
  const c = t.client();
  expect((await c.call('GET', 'me', undefined, { 'x-api-key': key })).json.username).toBe('alice');
  expect((await c.call('GET', 'me', undefined, { 'x-api-key': 'wrong' })).status).toBe(401);
  expect(JSON.stringify(t.all('SELECT * FROM users'))).not.toContain(key);
});

test('requests from other sites are refused', async () => {
  const send = (origin: string) => alice.call('PATCH', 'me', { displayName: 'Alice' }, { origin });
  expect((await send('http://evil.example')).status).toBe(403);
  expect((await send('null')).status).toBe(403);
  expect((await send('http://curatarr.test')).status).toBe(200);
});

test('single sign-on creates accounts, applies groups and links existing users', async () => {
  const set = (b: object) => alice.put('settings/oidc', b);
  expect((await set({ issuer: 'http://127.0.0.1:9', clientId: 'curatarr' })).status).toBe(400);
  expect((await set({ issuer: idp.url, clientId: 'curatarr', clientSecret: 'hush', allowedGroup: 'media', adminGroup: 'admins' })).status).toBe(200);
  const settings = await alice.get('settings');
  expect(settings.text).not.toContain('hush');
  expect(settings.json.oidc.hasClientSecret).toBe(true);
  expect((await set({ disableLocalLogin: true })).status).toBe(409);

  const bob = t.client();
  expect((await sso(bob)).headers.location).toBe('/');
  expect((await bob.get('me')).json).toMatchObject({ username: 'bob', role: 'user', hasPassword: false });

  person = { ...person, groups: ['admins'] };
  await sso(bob);
  expect((await bob.get('me')).json.role).toBe('admin');

  person = { sub: 'u-2', preferred_username: 'eve', groups: ['other'] };
  expect((await sso(t.client())).headers.location).toMatch(/login\?error=.*group/);

  person = { sub: 'u-3', preferred_username: 'alice', groups: ['admins'] };
  expect((await sso(alice, 'auth/oidc/link')).headers.location).toBe('/settings/profile');
  const again = t.client();
  await sso(again);
  expect((await again.get('me')).json.id).toBe((await alice.get('me')).json.id);
  expect((await set({ disableLocalLogin: true })).status).toBe(200);
  expect((await t.client().post('auth/login', { username: 'alice', password: 'correct horse' })).status).toBe(403);
});

test('single sign-on rejects a forged state, a replayed token and a missing cookie', async () => {
  const c = t.client();
  await c.get('auth/oidc/login');
  expect((await c.get('auth/oidc/callback?code=abc&state=forged')).headers.location).toMatch(/error/);
  badNonce = true;
  expect((await sso(t.client())).headers.location).toMatch(/error/);
  badNonce = false;
  expect((await t.client().get('auth/oidc/callback?code=abc&state=x')).headers.location).toMatch(/expired/);
});

test('repeated password guesses are slowed down', async () => {
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await t.client().post('auth/login', { username: 'x', password: 'y' })).status;
  expect(last).toBe(429);
});
