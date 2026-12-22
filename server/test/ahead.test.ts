import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

let down = false;
const tmdb = await mock((r) => {
  const u = new URL(r.url, 'http://x'), id = Number(u.pathname.split('/')[2]);
  if (down) return { status: 404, body: {} };
  return u.pathname.startsWith('/movie/') ? { body: { id, title: 'x', overview: 'y', credits: {}, release_dates: {}, videos: {} } } : { body: {} };
});
const t = await boot({ TMDB_URL: tmdb.url });
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { c = await admin(t); await seedCatalog(t); });
const { getAhead } = await import('../src/ahead.ts');
const job = { userId: null, stopping: () => false, progress: () => {} };

test('what somebody plans to watch is read before they open it, and only once a week', async () => {
  expect(await getAhead(job)).toEqual({ posters: 0, titles: 0 }); // no key, so nobody to ask
  const { saveSettings } = await import('../src/settings.ts');
  saveSettings('tmdb', { apiKey: 'k' });
  t.run("UPDATE titles SET poster_url = NULL, tmdb_synced_at = '2026-01-01T00:00:00.000Z'"); // no pictures from the real internet
  const dune = t.get<any>("SELECT id FROM titles WHERE imdb_id = 'tt1160419'").id;
  await c.put(`titles/${dune}/state`, { watchlist: true });
  const before = tmdb.seen.length;
  expect(await getAhead(job)).toEqual({ posters: 0, titles: 1 });
  const asked = tmdb.seen.length;
  expect(asked).toBeGreaterThan(before);
  expect((await c.get(`titles/${dune}/details`)).status).toBe(200);
  expect(tmdb.seen.length).toBe(asked); // opening the page asks nobody
  expect(await getAhead(job)).toEqual({ posters: 0, titles: 0 });
});

test('the choices in the filters are counted again only by the background job', async () => {
  const genres = async () => (await c.get('facets')).json.genres;
  const was = await genres();
  t.run("UPDATE titles SET genres = '|Western|', votes = 9000 WHERE imdb_id = 'tt1160419'");
  expect(await genres()).toEqual(was);
  await getAhead(job);
  expect(await genres()).toContain('Western');
});
