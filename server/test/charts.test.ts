import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

let down = false, body: any;
const film = (id: number, title: string, release_date: string) => ({ id, title, release_date });
const AMELIE = film(194, 'Amélie', '2001-04-25'), DUNE = film(438631, 'Dune', '2021-09-15'), SHAWSHANK = film(278, 'The Shawshank Redemption', '1994-09-23');
const tmdb = await mock((r) => {
  const u = new URL(r.url, 'http://x'), q = u.searchParams, on = `${q.get('watch_region')} ${q.get('with_watch_providers')}`;
  if (down) return { status: 404, body: {} };
  if (u.pathname.startsWith('/watch/providers/')) return { body: { results: [
    { provider_id: 8, provider_name: 'Netflix', display_priorities: { US: 0, IN: 1, GB: 0 } }, { provider_id: 175, provider_name: 'Netflix Kids', display_priorities: { US: 9 } }, { provider_id: 237, provider_name: 'Sony Liv', display_priorities: { IN: 4 } },
  ] } };
  if (u.pathname === '/discover/movie') return { body: on === 'US 8' ? (q.get('page') === '1' ? { results: [AMELIE], total_pages: 2 } : { results: [DUNE, film(4, 'Unheard Of', '2026-01-01')], total_pages: 2 }) : on === 'IN 237' ? { results: [SHAWSHANK], total_pages: 1 } : { results: [], total_pages: 0 } };
  if (u.pathname === '/movie/popular') return { body: { results: [DUNE], total_pages: 1 } };
  return { body: { results: [] } };
});
const trakt = await mock((r) => (r.headers['trakt-api-key'] !== 'app' ? { status: 403, body: {} } : { body: r.url.startsWith('/movies/boxoffice') ? [{ revenue: 1, movie: { title: 'Dune', year: 2021, ids: { imdb: 'tt1160419' } } }] : [] }));
const web = await mock(() => (body === undefined ? { status: 500, body: {} } : { body }));
const t = await boot({ TMDB_URL: tmdb.url, TRAKT_URL: trakt.url, ALLOW_PRIVATE_LIST_URLS: 'true' });
const { saveSettings } = await import('../src/settings.ts');
const { refreshCharts, withCharts } = await import('../src/charts.ts');
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { c = await admin(t); await seedCatalog(t); await t.idle(); });
const US = { key: 'service:movie:US:8', name: 'Netflix · United States' }, SONY = { key: 'service:movie:IN:237', name: 'Sony Liv · India' };
const rules = (charts: object[], more = {}) => ({ rules: { kind: 'movie', charts, sort: 'chart', ...more } });
const titles = async (charts: object[], more = {}) => { const r = await c.post('discover', rules(charts, more)); expect(r.status, r.text).toBe(200); return r.json.map((x: any) => x.title); };
const find = async (q: string, home = 'IN') => (await c.get(`charts/search?${new URLSearchParams({ kind: 'movie', q, home })}`)).json.map((x: any) => x.name);
const rows = async () => (await c.get('charts')).json;
const job = { userId: null, stopping: () => false, progress: () => {} };

test('without keys, only lists that need none are offered, and the rest say what is missing', async () => {
  expect(await find('')).toContain('IMDb Moviemeter');
  expect(await find('tmdb')).toEqual([]);
  const r = await c.post('discover', rules([US]));
  expect(r.status).toBe(400); expect(r.json.error).toMatch(/needs a TMDB key/);
  saveSettings('tmdb', { apiKey: 'k' });
});

test('services are found with or without a country, the reader\'s own first', async () => {
  expect((await find('netflix')).slice(0, 3)).toEqual(['Netflix · India', 'Netflix · United States', 'Netflix · United Kingdom']);
  expect(await find('netflix us')).toEqual(['Netflix · United States', 'Netflix Kids · United States']);
  expect(await find('sonyliv india')).toEqual(['Sony Liv · India']);
  expect(await find('', 'US')).toEqual(expect.arrayContaining(['Popular on TMDB', 'Netflix · United States']));
});

test('lists from different countries add up, in their own order, and narrow with other rules', async () => {
  expect(await titles([US])).toEqual(['Amélie', 'Dune']);
  expect((await titles([US, SONY])).sort()).toEqual(['Amélie', 'Dune', 'The Shawshank Redemption']);
  expect(await titles([US, SONY], { yearMin: 2010 })).toEqual(['Dune']);
  const asked = tmdb.seen.length;
  expect(await titles([US, SONY, { key: 'tmdb:movie/popular', name: 'Popular on TMDB' }])).toHaveLength(3);
  expect(tmdb.seen.length).toBe(asked + 1); // what was read before is not asked for again
  const l = (await c.post('lists', { name: 'Both', mode: 'smart', kind: 'movie', ...rules([US, SONY]) })).json;
  const why = (await c.post('lists/explain', { listId: l.id, titleId: t.get<any>("SELECT id FROM titles WHERE imdb_id = 'tt1160419'").id })).json;
  expect(why.reasons).toContainEqual({ text: 'On Netflix · United States or Sony Liv · India', ok: true, actual: null });
});

test('a list that breaks keeps its titles, and says so to administrators', async () => {
  t.run("UPDATE charts SET fetched_at = '2020-01-01T00:00:00.000Z'");
  down = true;
  const r = await refreshCharts(job);
  expect(r.failed.join()).toMatch(/Netflix/);
  expect(await titles([US])).toEqual(['Amélie', 'Dune']);
  expect((await rows()).find((x: any) => x.key === US.key)).toMatchObject({ titles: 2, usedBy: 1, error: expect.any(String), failingSince: expect.any(String) });
  // One that was never read has nothing to fall back on, unless another list has.
  const GB = { key: 'service:movie:GB:8', name: 'Netflix · United Kingdom' };
  expect((await c.post('discover', rules([GB]))).status).toBeGreaterThanOrEqual(400);
  expect(await titles([GB, US])).toEqual(['Amélie', 'Dune']);
  down = false;
  expect((await c.post('charts/refresh', { key: US.key })).status).toBe(200);
  expect((await rows()).find((x: any) => x.key === US.key)).toMatchObject({ error: null, failingSince: null });
});

test('administrators add, remove and put back lists', async () => {
  expect((await c.post('charts', { kind: 'movie', name: 'Mine', address: `${web.url}/a.json` })).status).toBe(400); // it does not work, so it is not kept
  body = [{ title: 'Dune', tmdb_id: 438631, imdb_id: 'tt1160419' }];
  const made = await c.post('charts', { kind: 'movie', name: 'Mine', address: `${web.url}/a.json` });
  expect(made.json).toMatchObject({ titles: 1 });
  expect((await c.post('charts', { kind: 'movie', name: 'Again', address: `${web.url}/a.json` })).json.error).toMatch(/already there/);
  expect(await find('mine')).toEqual(['Mine']);
  expect(await titles([{ key: made.json.key, name: 'Mine' }])).toEqual(['Dune']);
  await c.post('charts/remove', { key: made.json.key });
  expect(await find('mine')).toEqual([]);
  expect(await titles([{ key: made.json.key, name: 'Mine' }])).toEqual([]);

  const popular = { key: 'tmdb:movie/popular' };
  await c.post('charts/remove', popular);
  expect(await find('popular on tmdb')).toEqual([]);
  await refreshCharts(job); // it stays away
  expect((await rows()).find((x: any) => x.key === popular.key)).toMatchObject({ removed: true, titles: 0 });
  await c.post('charts/restore', popular); await t.idle();
  expect(await find('popular on tmdb')).toEqual(['Popular on TMDB']);

  await c.post('users', { username: 'bob', password: 'another horse', role: 'user' });
  const bob = t.client(); await bob.post('auth/login', { username: 'bob', password: 'another horse' });
  expect((await bob.get('charts')).status).toBe(403);
  expect((await bob.post('charts/remove', popular)).status).toBe(403);
  expect((await bob.get('charts/search?kind=movie')).status).toBe(200);
});

test('Trakt charts appear with a Trakt app', async () => {
  expect(await find('box office')).toEqual([]);
  saveSettings('trakt', { clientId: 'app', clientSecret: 's' });
  expect(await find('box office')).toEqual(['Weekend box office']);
  expect(await titles([{ key: 'trakt:movies/boxoffice', name: 'Weekend box office' }])).toEqual(['Dune']);
});

test('rules exported by older versions keep their services', () => {
  expect(withCharts({ kind: 'movie', services: [8, 15], serviceCountry: 'US', sort: 'streaming' })).toEqual({ kind: 'movie', sort: 'chart', charts: [{ key: 'service:movie:US:8', name: 'Streaming service 8 · US' }, { key: 'service:movie:US:15', name: 'Streaming service 15 · US' }] });
  expect(withCharts({ kind: 'movie', services: [], serviceCountry: '', sort: 'streaming' })).toEqual({ kind: 'movie', sort: 'trend' });
  expect(withCharts({ kind: 'movie', charts: [{ key: 'own:1', name: 'x' }, US] }).charts).toEqual([US]);
});
