import { expect, test } from 'vitest';
import { boot, mock } from './helpers.ts';

await boot();
const { fetchUserUrl, isPrivateAddress, request } = await import('../src/net.ts');

test('user-supplied addresses cannot reach the local network', async () => {
  const s = await mock(() => ({ body: 'secret' }));
  await expect(fetchUserUrl(s.url)).rejects.toThrow(/private/);
  await expect(fetchUserUrl(s.url.replace('127.0.0.1', 'localhost'))).rejects.toThrow(/private/);
  await expect(fetchUserUrl('file:///etc/passwd')).rejects.toThrow(/http/);
  expect(s.seen.length).toBe(0);
  for (const ip of ['10.1.2.3', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) expect(isPrivateAddress(ip), ip).toBe(true);
  for (const ip of ['1.1.1.1', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
});

test('retries a rate limit, but never repeats a write', async () => {
  let n = 0;
  const s = await mock(() => (++n === 1 ? { status: 429, body: {}, headers: { 'retry-after': '0.01' } } : { body: { ok: 1 } }));
  expect((await request(s.url)).status).toBe(200);
  n = 0;
  expect((await request(s.url, { method: 'POST', body: '{}' })).status).toBe(429);
  expect(n).toBe(1);
});

test('every place that holds the version agrees', async () => {
  const { readFileSync } = await import('node:fs');
  const { config } = await import('../src/config.ts');
  const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
  expect(config.version).toBe(JSON.parse(read('package.json')).version);
  expect(config.version).toBe(JSON.parse(read('package-lock.json')).version);
  expect(read('CHANGELOG.md')).toContain(`\n## ${config.version}\n`);
});
