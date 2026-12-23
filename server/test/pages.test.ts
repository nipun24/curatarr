import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

let up = true;
const PAGES: Record<string, [string, string?][]> = {
  tt1160419: [['m/dune_2021', 'movie/dune-2021']], tt0903747: [['tv/breaking_bad/s01'], ['tv/breaking_bad', 'movie/not-a-show']], tt0087182: [['javascript:alert(1)', '../x']],
};
const wikidata = await mock((r) => {
  if (!up) return { status: 500, body: {} };
  const ids = [...decodeURIComponent(r.url).matchAll(/"(tt\d+)"/g)].map((m) => m[1]!);
  return { body: { results: { bindings: ids.flatMap((i) => (PAGES[i] ?? []).map(([rt, mc]) => ({ i: { value: i }, rt: { value: rt }, ...(mc && { mc: { value: mc } }) }))) } } };
});
const t = await boot({ WIKIDATA_URL: wikidata.url });
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { c = await admin(t); await seedCatalog(t); });
const id = (imdb: string) => t.get<any>('SELECT id FROM titles WHERE imdb_id = ?', imdb).id as number;
const pages = async (imdb: string) => (await c.get(`titles/${id(imdb)}/pages`)).json;
const age = (days: number) => t.run('UPDATE title_pages SET fetched_at = ?', new Date(Date.now() - days * 86400_000).toISOString());

test('scores link to the page of the title itself, which is looked up once', async () => {
  expect(await pages('tt1160419')).toEqual({ tomatoes: 'm/dune_2021', metacritic: 'movie/dune-2021' });
  expect(await pages('tt0903747')).toEqual({ tomatoes: 'tv/breaking_bad', metacritic: null }); // not a season, and not a movie
  expect(await pages('tt0087182')).toEqual({ tomatoes: null, metacritic: null }); // nothing that is not an address
  const asked = wikidata.seen.length;
  await pages('tt1160419'); await pages('tt0087182');
  expect(wikidata.seen.length).toBe(asked);
  age(40);
  await pages('tt1160419');
  expect(wikidata.seen.length).toBe(asked);
  await pages('tt0087182'); // it may have a page by now
  expect(wikidata.seen.length).toBe(asked + 1);
  age(200);
  up = false;
  expect(await pages('tt1160419')).toEqual({ tomatoes: 'm/dune_2021', metacritic: 'movie/dune-2021' });
  up = true;
  expect((await t.client().get(`titles/${id('tt1160419')}/pages`)).status).toBe(401);
});

test('the background job asks for many titles at once', async () => {
  const { getAhead } = await import('../src/ahead.ts');
  const job = { userId: null, stopping: () => false, progress: () => {} };
  t.run('DELETE FROM title_pages');
  for (const x of ['tt1160419', 'tt0087182', 'tt0903747']) await c.put(`titles/${id(x)}/state`, { watchlist: true });
  up = false;
  await getAhead(job); // no answer is no reason to fail
  up = true;
  const asked = wikidata.seen.length;
  await getAhead(job); await getAhead(job);
  expect(wikidata.seen.length).toBe(asked + 1);
  expect(await pages('tt1160419')).toMatchObject({ tomatoes: 'm/dune_2021' });
  expect(wikidata.seen.length).toBe(asked + 1);
});
