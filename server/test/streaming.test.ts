import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

let down = false, empty = false;
const tmdb = await mock((r) => {
  const u = new URL(r.url, 'http://x'), q = u.searchParams;
  if (q.get('api_key') !== 'good') return { status: 401, body: {} };
  if (down) return { status: 404, body: {} };
  if (u.pathname === '/configuration') return { body: {} };
  if (u.pathname === '/watch/providers/regions') return { body: { results: [{ iso_3166_1: 'US' }, { iso_3166_1: 'IN' }] } };
  if (u.pathname === '/watch/providers/movie') return { body: { results: [{ provider_id: 15, provider_name: 'Hulu', display_priorities: { US: 5 } }, { provider_id: 8, provider_name: 'Netflix', display_priorities: { US: 0 } }] } };
  if (u.pathname === '/watch/providers/tv') return { body: { results: [{ provider_id: 8, provider_name: 'Netflix', display_priorities: { US: 0 } }] } };
  if (u.pathname === '/discover/movie' && empty) return { body: { results: [], total_pages: 0 } };
  // Dune (2021) has its ID in the catalogue. Amélie is found by name and year here, and the last one is not in the catalogue.
  if (u.pathname === '/discover/movie' && q.get('watch_region') === 'US') {
    if (q.get('with_watch_providers') === '15') return { body: { results: [{ id: 278, title: 'The Shawshank Redemption', release_date: '1994-09-23' }], total_pages: 1 } };
    return { body: q.get('page') === '1' ? { results: [{ id: 194, title: 'Amélie', release_date: '2001-04-25' }], total_pages: 2 } : { results: [{ id: 438631, title: 'Dune', release_date: '2021-09-15' }, { id: 4, title: 'Unheard Of', release_date: '2026-01-01' }], total_pages: 2 } };
  }
  if (u.pathname === '/discover/tv') return { body: { results: [{ id: 1396, name: 'Breaking Bad', first_air_date: '2008-01-20' }, { id: 2316, name: 'The Office', first_air_date: '2005-03-24' }], total_pages: 1 } };
  return undefined;
});
const t = await boot({ TMDB_URL: tmdb.url });
const { saveSettings } = await import('../src/settings.ts');
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { c = await admin(t); await seedCatalog(t); });
const on = (services: number[], more = {}) => ({ rules: { kind: 'movie', services, serviceCountry: 'US', sort: 'streaming', ...more } });
const titles = async (services: number[], more = {}) => { const r = await c.post('discover', on(services, more)); expect(r.status).toBe(200); return r.json.map((x: any) => x.title); };
const calls = () => tmdb.seen.filter((x) => x.url.startsWith('/discover')).length;
const age = () => t.run("UPDATE streaming_charts SET fetched_at = '2020-01-01T00:00:00.000Z'");

test('without a TMDB key, it says what is missing', async () => {
  expect((await c.get('streaming?country=US')).json).toEqual({ ready: false, countries: [], services: [] });
  const r = await c.post('discover', on([8]));
  expect(r.status).toBe(400); expect(r.json.error).toMatch(/need a TMDB key/);
  saveSettings('tmdb', { apiKey: 'good' });
});

test('services of a country, best known first', async () => {
  expect((await c.get('streaming?country=US')).json).toEqual({ ready: true, countries: ['US', 'IN'], services: [{ id: 8, name: 'Netflix' }, { id: 15, name: 'Hulu' }] });
  expect((await c.get('streaming?country=us')).status).toBe(400);
});

test('titles come in the order of the service, and combine with other rules', async () => {
  expect(await titles([8])).toEqual(['Amélie', 'Dune']);
  expect(await titles([8], { ascending: true })).toEqual(['Dune', 'Amélie']);
  expect(await titles([8], { yearMin: 2010 })).toEqual(['Dune']);
  expect((await titles([8, 15])).sort()).toEqual(['Amélie', 'Dune', 'The Shawshank Redemption']);
  expect(calls()).toBe(3); // two pages and one, read once each
  expect((await c.post('discover', on([8], { serviceCountry: '' }))).status).toBe(400);
  const shows = await c.post('discover', on([8], { kind: 'show', ended: true, ratingMin: 9.2 }));
  expect(shows.json.map((x: any) => x.title)).toEqual(['Breaking Bad']);
});

test('a list on a service explains itself, and survives TMDB being away', async () => {
  const l = (await c.post('lists', { name: 'N', mode: 'smart', ...on([8]), kind: 'movie' })).json;
  expect(l).toMatchObject({ items: 2, error: null });
  const dune = t.get<any>("SELECT id FROM titles WHERE imdb_id = 'tt1160419'").id;
  const why = (await c.post('lists/explain', { listId: l.id, titleId: dune })).json;
  expect(why.position).toBe(2);
  expect(why.reasons).toContainEqual({ text: 'Popular on Netflix in United States', ok: true, actual: null });

  age(); empty = true; // nothing at all is far more often a fault than the truth
  expect((await c.post(`lists/${l.id}/refresh`)).json).toEqual({ items: 2 });
  empty = false; down = true;
  const before = calls();
  expect(await titles([8])).toEqual(['Amélie', 'Dune']);
  expect(calls()).toBe(before); // it just failed, so TMDB is left alone for a few minutes
  expect((await c.post('discover', on([99]))).status).toBe(502); // never read, so there is nothing to fall back on
  down = false;
});
