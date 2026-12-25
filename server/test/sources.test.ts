import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

let down = false, broken = '';
const movie = (id: number, imdb: string, o: object = {}) => ({ id, imdb_id: imdb, overview: `About ${id}`, poster_path: `/${id}.jpg`, original_language: 'en', origin_country: ['US'], runtime: 100, ...o });
const MOVIES = [movie(278, 'tt0111161'), movie(194, 'tt0211915', { original_language: 'fr', origin_country: ['FR', 'DE'] }), movie(438631, 'tt1160419', {
  tagline: 'It begins', release_date: '2021-09-15', vote_average: 7.8, vote_count: 1000, production_companies: [{ id: 923, name: 'Legendary' }], belongs_to_collection: { id: 726871, name: 'Dune Collection' }, keywords: { keywords: [{ id: 818, name: 'based on novel or book' }, { id: 9951, name: 'alien' }] },
  credits: { cast: [{ id: 1190668, name: 'Timothée Chalamet', character: 'Paul', profile_path: '/abc12.jpg' }, { name: 'Nobody', character: '', profile_path: '/../x' }], crew: [{ id: 137427, name: 'Denis Villeneuve', job: 'Director' }, { name: 'Denis Villeneuve', job: 'Screenplay' }, { name: 'Jon Spaihts', job: 'Screenplay' }] },
  release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: '' }, { certification: 'PG-13' }] }, { iso_3166_1: 'FR', release_dates: [{ certification: '' }] }] },
  backdrop_path: '/dune1.jpg', videos: { results: [{ site: 'YouTube', type: 'Teaser', key: 'teaser1' }, { site: 'YouTube', type: 'Trailer', key: 'fanmade' }, { site: 'YouTube', type: 'Trailer', key: 'n9xhJrPXop4', official: true }] },
}), movie(841, 'tt0087182', { original_language: 'cn' }), movie(5, 'tt7777777')];
const SHOWS = [{ id: 1396, imdb: 'tt0903747', tvdb: 81189 }, { id: 2996, imdb: 'tt0290978', tvdb: 78107 }];
const tmdb = await mock((r) => {
  const u = new URL(r.url, 'http://x');
  if (u.searchParams.get('api_key') !== 'good' && r.headers.authorization !== `Bearer ${'t'.repeat(50)}`) return { status: 401, body: {} };
  if (down) return { status: 500, body: {} };
  if (u.pathname === '/configuration') return { body: {} };
  if (broken && u.pathname.includes(broken)) return { status: 500, body: {} };
  const [, what, id] = u.pathname.split('/');
  if (what === 'movie') { const m = MOVIES.find((x) => x.id === Number(id)); return m && { body: m }; }
  if (what === 'tv') { const s = SHOWS.find((x) => x.id === Number(id)); return s && { body: { id: s.id, status: 'Ended', overview: 'TMDB summary', poster_path: '/tv.jpg', original_language: 'en', origin_country: ['GB'], seasons: [], created_by: [{ id: 66633, name: 'Vince Gilligan' }], networks: [{ id: 923, name: 'AMC' }], keywords: { results: [{ id: 9951, name: 'alien' }] }, content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-MA' }] }, external_ids: { imdb_id: s.imdb, tvdb_id: s.tvdb } } }; }
  if (what === 'search') { const q = u.searchParams.get('query'); return { body: { results: q === 'Fabulous Amelie' ? [{ id: 194, title: 'Amélie', release_date: '2001-04-25', vote_count: 9 }] : q === 'Old Duna' ? [{ id: 841, title: 'Dune', release_date: '1984-12-14', vote_count: 9 }] : [] } }; }
  if (what === 'find') {
    const by = u.searchParams.get('external_source');
    return { body: { movie_results: MOVIES.filter((m) => m.imdb_id === id).map(({ id }) => ({ id })), tv_results: SHOWS.filter((s) => (by === 'tvdb_id' ? String(s.tvdb) : s.imdb) === id).map(({ id }) => ({ id })) } };
  }
  return undefined;
});
let token = 'one', tvdbDown = false;
let hold: Promise<void> | undefined;
const tvdb = await mock(async (r) => {
  if (r.url === '/login') { const b = JSON.parse(r.body); return b.apikey === 'vk' && b.pin === '12' ? { body: { data: { token } } } : { status: 401, body: {} }; }
  if (r.headers.authorization !== `Bearer ${token}`) return { status: 401, body: {} };
  await hold;
  if (tvdbDown) return { status: 500, body: {} };
  if (r.url.startsWith('/search/remoteid/tt0903747')) return { body: { data: [{ movie: { id: 1 } }, { series: { id: 81189 } }] } };
  if (r.url.startsWith('/series/555/extended')) return { body: { data: { id: 555, firstAired: '2005-03-24', remoteIds: [] } } };
  if (r.url.startsWith('/search/remoteid/tt0386676')) return { body: { data: [{ series: { id: 73244 } }] } };
  if (r.url.startsWith('/series/81189/extended')) return { body: { data: { id: 81189, status: { name: 'Ended' }, overview: 'original', image: '/banners/p.jpg', translations: { overviewTranslations: [{ language: 'eng', overview: 'TVDB summary' }] } } } };
  const page = r.url.match(/^\/series\/81189\/episodes\/official\/eng\?page=(\d)/)?.[1];
  const e = (id: number, seasonNumber: number, number: number, aired: string | null) => ({ id, seasonNumber, number, name: `E${number}`, aired, runtime: 45 });
  if (page === '0') return { body: { data: { episodes: [e(1, 0, 1, null), e(2, 1, 1, '2008-01-20'), e(3, 1, 2, '2008-01-27')] }, links: { next: 'more' } } };
  if (page === '1') return { body: { data: { episodes: [e(4, 1, 3, null)] }, links: { next: null } } };
  return undefined;
});

const t = await boot({ TMDB_URL: tmdb.url, TVDB_URL: tvdb.url });
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { c = await admin(t); await seedCatalog(t); });
const row = (imdb: string) => t.get<any>('SELECT * FROM titles WHERE imdb_id = ?', imdb);
const match = async () => { const { enqueue } = await import('../src/jobs.ts'); const j = enqueue('titles.match'); await t.idle(); return t.job(j.id); };

test('details need no key, and say nothing without one', async () => {
  expect((await c.get(`titles/${row('tt1160419').id}/details`)).json).toEqual({ problem: null, scores: { tomatoes: null, metacritic: null } });
});

test('a wrong key is refused before it is saved', async () => {
  expect((await c.put('settings/tmdb', { apiKey: 'bad' })).json.error).toMatch(/TMDB did not accept/);
  expect((await c.put('settings/tvdb', { apiKey: 'vk' })).json.error).toMatch(/subscriber PIN/);
  expect((await c.get('settings')).json).toMatchObject({ tmdb: { hasApiKey: false }, tvdb: { hasApiKey: false } });
});

test('TMDB fills in and corrects IDs, languages and countries', async () => {
  t.run("UPDATE titles SET tmdb_id = 5 WHERE imdb_id = 'tt1160419'"); // an ID that belongs to another film
  t.run("UPDATE titles SET tmdb_id = 999 WHERE imdb_id = 'tt9000001'"); // and one TMDB has never heard of
  broken = '/movie/278';
  expect((await c.put('settings/tmdb', { apiKey: 'good' })).status).toBe(200);
  await t.idle();
  const j = t.get<any>("SELECT * FROM jobs WHERE type = 'titles.match'");
  expect(JSON.parse(j.result)).toEqual({ checked: 7, matched: 5, failed: 1 }); // one broken answer does not stop the rest
  broken = '';
  expect(row('tt1160419')).toMatchObject({ tmdb_id: 438631, languages: '|en|', countries: '|US|', overview: 'About 438631', poster_url: 'https://image.tmdb.org/t/p/w500/438631.jpg' });
  expect(row('tt9000001').tmdb_id).toBeNull();
  expect(row('tt0211915')).toMatchObject({ languages: '|fr|', countries: '|DE|FR|' });
  expect(row('tt0087182').languages).toBe('|zh|');
  expect(row('tt0290978')).toMatchObject({ tmdb_id: 2996, tvdb_id: 78107, countries: '|GB|' }); // TVDB's ID comes from TMDB too
  expect(t.all("SELECT 1 FROM titles WHERE tmdb_synced_at IS NULL")).toEqual([]);
  // Nothing from the shipped map is left on a title TMDB does not have.
  expect(row('tt0386676')).toMatchObject({ tmdb_id: null, tvdb_id: null, languages: '', countries: '' });

  const asked = tmdb.seen.length;
  expect((await match()).result.checked).toBe(0); // nothing is asked for twice
  expect(tmdb.seen.length).toBe(asked);
  await seedCatalog(t); // and the shipped map does not overwrite what TMDB said
  expect(row('tt0903747').countries).toBe('|GB|');
  expect(row('tt0386676')).toMatchObject({ tvdb_id: null, languages: '' });
});

test('lists can filter on keywords, people, studios, franchises and age ratings', async () => {
  const names = async (rules: object) => { const r = await c.post('lists/preview', { rules }); expect(r.status, r.text).toBe(200); return r.json.items.map((x: any) => x.title).sort(); };
  const tag = (type: string, id: number, name = 'x') => ({ type, id, name }), DUNE = [row('tt1160419').title];
  const dune = { kind: 'movie', tags: [tag('keyword', 818)] };
  expect(await names(dune)).toEqual(DUNE);
  for (const [type, id] of [['cast', 1190668], ['director', 137427], ['studio', 923], ['franchise', 726871]] as const) expect(await names({ kind: 'movie', tags: [tag(type, id)] })).toEqual(DUNE);
  expect(await names({ kind: 'movie', tags: [tag('keyword', 818), tag('keyword', 1)] })).toEqual(DUNE); // either keyword
  expect(await names({ kind: 'movie', tags: [tag('keyword', 818), tag('cast', 1)] })).toEqual([]); // but a keyword and an actor both count
  expect((await names({ kind: 'movie', tagsNone: [tag('director', 137427)] })).length).toBe((await names({ kind: 'movie' })).length - 1);
  // A network and a company can share a number at TMDB.
  expect(await names({ kind: 'show', tags: [tag('studio', 923)] })).toEqual([]);
  expect(await names({ kind: 'show', tags: [tag('studio', -923)] })).toContain('Breaking Bad');
  expect(await names({ kind: 'show', tags: [tag('director', 66633)], certs: ['TV-MA'], certCountry: 'US' })).toContain('Breaking Bad');
  expect(await names({ kind: 'movie', certs: ['PG-13', 'R'], certCountry: 'US' })).toEqual(DUNE);
  expect(await names({ kind: 'movie', certs: ['PG-13'], certCountry: 'GB' })).toEqual([]);
  const all = (ids: number[]) => ({ kind: 'movie', advanced: { match: 'all', rules: [{ field: 'keyword', op: 'all', value: ids.map((id) => ({ id, name: `k${id}` })) }] } });
  expect(await names(all([818, 9951]))).toEqual(DUNE);
  expect(await names(all([818, 1]))).toEqual([]);

  // The reasons name what the title really has.
  const why = (await c.post('lists/explain', { titleId: row('tt1160419').id, rules: { kind: 'movie', tags: [tag('keyword', 1, 'heist')], certs: ['R'], certCountry: 'US' } })).json.reasons;
  expect(why).toContainEqual({ text: 'Keyword includes heist', ok: false, actual: expect.stringContaining('alien') });
  expect(why).toContainEqual({ text: 'Age rating in United States is R', ok: false, actual: 'PG-13' });

  expect((await c.get('tags?type=director&q=villen')).json).toMatchObject({ items: [{ id: 137427, name: 'Denis Villeneuve', uses: 1 }], collecting: false });
  expect((await c.get('tags?type=cast&q=timothee')).json.items[0].name).toBe('Timothée Chalamet'); // accents do not matter
  expect((await c.get('tags?type=keyword')).json.items[0]).toMatchObject({ name: 'alien' }); // the most common first
  expect((await c.get('tags?type=nonsense')).status).toBe(400);
  expect((await c.post('discover/total', { rules: dune })).json).toEqual({ total: 1 });
});

test('titles matched before these filters existed are read once more', async () => {
  const uses = () => t.get<any>("SELECT uses FROM tags WHERE type = 'keyword' AND id = 9951").uses, before = uses();
  const forget = () => t.run('DELETE FROM title_facts WHERE title_id = ?', row('tt1160419').id);
  forget();
  expect((await match()).result).toMatchObject({ checked: 1, matched: 1 });
  expect(uses()).toBe(before); // read twice, counted once
  // One that cannot be read must not be tried again and again in the same run.
  forget();
  broken = '/movie/438631';
  expect((await match()).result).toMatchObject({ checked: 0, failed: 1 });
  broken = '';
  expect((await match()).result.checked).toBe(0);
});

test('matching stops when TMDB is down, and carries on later', async () => {
  t.run('UPDATE titles SET tmdb_synced_at = NULL');
  const { saveSettings } = await import('../src/settings.ts');
  saveSettings('tmdb', { apiKey: 'revoked' });
  const refused = await match();
  expect(refused).toMatchObject({ status: 'failed', error: 'TMDB did not accept the key' });
  expect(row('tt1160419').tmdb_id).toBe(438631);
  expect((await c.put('settings/tmdb', { apiKey: 't'.repeat(50) })).status).toBe(200); // a read token works as well
  await t.idle();
  expect(t.all('SELECT 1 FROM titles WHERE tmdb_synced_at IS NULL')).toEqual([]);
});

test('an import looks up online what the catalogue cannot place', async () => {
  t.run("UPDATE titles SET tvdb_id = NULL WHERE imdb_id = 'tt0290978'");
  const up = await t.upload(c, 'x.csv', 'title,year,tvdb_id,season,episode,watched_at\nFabulous Amelie,2001,,,,2020-01-01\nOld Duna,,,,,2020-01-01\nNothing Like It,2001,,,,2020-01-01\nThe Office UK,,78107,1,1,2020-01-01');
  await t.idle();
  const i = (await c.get(`imports/${up.json.id}`)).json;
  expect(i.summary).toMatchObject({ plays: 3, titles: { found: 2, guess: 1, none: 1, new: 0 } });
  await c.post(`imports/${i.id}/apply`);
  await t.idle();
  expect((await c.get(`imports/${i.id}`)).json.report).toMatchObject({ plays: 3, skippedCount: 1 });
  const seen = t.all<any>('SELECT t.imdb_id i FROM plays p JOIN titles t ON t.id = p.title_id ORDER BY 1').map((x) => x.i);
  expect(seen).toEqual(['tt0087182', 'tt0211915', 'tt0290978']);
  expect(row('tt0290978').tvdb_id).toBe(78107); // and the show is found by its ID next time

  down = true; // an outage only means fewer matches
  const again = await t.upload(c, 'y.csv', 'title,year,watched_at\nFabulous Amelie,2001,2020-01-01\nDune,2021,2020-01-01');
  await t.idle();
  down = false;
  expect((await c.get(`imports/${again.json.id}`)).json).toMatchObject({ status: 'ready', summary: { plays: 1, titles: { none: 1, name: 1 } } });
});

test('TVDB supplies episodes and TMDB the summary', async () => {
  const bb = row('tt0903747').id;
  t.run("INSERT INTO episodes (title_id, season, number, air_date) VALUES (?, 1, 1, '2008-01-21T02:00:00.000Z')", bb);
  t.run('UPDATE titles SET tvdb_id = NULL WHERE id = ?', bb);
  expect((await c.put('settings/tvdb', { apiKey: 'vk', pin: '12' })).status).toBe(200);
  await t.idle();
  const { refreshShow } = await import('../src/metadata.ts');
  expect(await refreshShow(row('tt0903747'))).toBe('TVDB');
  expect(row('tt0903747')).toMatchObject({ tvdb_id: 81189, meta_source: 'TVDB', status: 'ended', overview: 'TMDB summary' });
  expect(t.all('SELECT season, number, name, air_date, tvdb_id FROM episodes WHERE title_id = ? AND season = 1 ORDER BY number', bb)).toEqual([
    { season: 1, number: 1, name: 'E1', air_date: '2008-01-21T02:00:00.000Z', tvdb_id: 2 }, // the exact time is kept
    { season: 1, number: 2, name: 'E2', air_date: '2008-01-27', tvdb_id: 3 },
    { season: 1, number: 3, name: 'E3', air_date: '9999-12-31', tvdb_id: 4 },
  ]);
  // An old TVDB ID that TMDB does not have is checked with TVDB, and stays only if TVDB knows it, or cannot be reached.
  const office = async () => { t.run("UPDATE titles SET tvdb_id = 111, tmdb_synced_at = NULL WHERE imdb_id = 'tt0386676'"); await match(); return row('tt0386676').tvdb_id; };
  expect(await office()).toBe(73244);
  tvdbDown = true;
  expect(await office()).toBe(111);
  tvdbDown = false;
  token = 'two'; // the old token runs out
  expect(await refreshShow(row('tt0903747'))).toBe('TVDB');
  tvdbDown = true;
  await expect(refreshShow(row('tt0903747'))).rejects.toThrow(/500/);
  expect(row('tt0903747').meta_source).toBe('TVDB'); // an outage keeps the episodes as they are
  expect(t.all('SELECT 1 FROM episodes WHERE title_id = ? AND season = 1', bb)).toHaveLength(3);
  tvdbDown = false;
  // Two shows are called The Office. TVDB's year tells which one this is, although nothing links its ID to IMDb.
  t.run("UPDATE titles SET tvdb_id = NULL WHERE title = 'The Office'");
  t.run("UPDATE titles SET votes = 700000 WHERE imdb_id = 'tt0290978'");
  const up = await t.upload(c, 'z.csv', 'title,tvdb_id,season,episode,watched_at\nThe Office,555,1,1,2020-01-01');
  await t.idle();
  expect((await c.get(`imports/${up.json.id}`)).json.summary.titles).toMatchObject({ found: 1, new: 0 });
  await c.post(`imports/${up.json.id}/apply`);
  await t.idle();
  expect(t.all('SELECT 1 FROM plays WHERE title_id = ?', row('tt0386676').id)).toHaveLength(1);
  expect(row('tt0386676').tvdb_id).toBe(73244); // the episode update that follows asks TVDB, whose answer wins over the file
  // 777 no longer exists on TVDB. The name decides, and in 2003 only one of the two had started.
  t.run("UPDATE titles SET tvdb_id = 78107 WHERE imdb_id = 'tt0290978'");
  const old = await t.upload(c, 'tracking-prod-records-v2.csv', 'key,s_id,series_name,season_number,episode_number,created_at\nwatch-episode-1,777,The Office,1,2,2003-01-01 10:00:00');
  await t.idle();
  expect((await c.get(`imports/${old.json.id}/matches`)).json.items).toMatchObject([{ how: 'guess', match: { imdbId: 'tt0290978' } }]);
  // Without TMDB, TVDB's own summary and poster are used.
  await c.put('settings/tmdb', { apiKey: '' });
  await refreshShow(row('tt0903747'));
  expect(row('tt0903747')).toMatchObject({ overview: 'TVDB summary', poster_url: 'https://artworks.thetvdb.com/banners/p.jpg' });
  const s = (await c.get('settings')).text;
  expect(s).not.toContain('vk');
  await c.put('settings/tvdb', { apiKey: '' });
  expect((await c.get('settings')).json.tvdb).toEqual({ hasApiKey: false, hasPin: false });
});

test('cast, crew and other details come from TMDB and outlive it', async () => {
  const get = async (imdb: string) => (await c.get(`titles/${row(imdb).id}/details`)).json;
  down = false; broken = '';
  await c.put('settings/tmdb', { apiKey: 'good' });
  await t.idle();
  const dune = await get('tt1160419');
  expect(dune).toMatchObject({
    tagline: 'It begins', released: '2021-09-15', tmdbRating: 7.8, directors: ['Denis Villeneuve'], writers: ['Denis Villeneuve', 'Jon Spaihts'], companies: ['Legendary'],
    certificates: { US: 'PG-13' }, trailer: 'n9xhJrPXop4', backdrop: 'dune1.jpg', cast: [{ name: 'Timothée Chalamet', role: 'Paul', photo: 'abc12.jpg' }, { name: 'Nobody', role: null, photo: null }],
  });
  const asked = tmdb.seen.length;
  await get('tt1160419');
  expect(tmdb.seen.length).toBe(asked); // kept
  t.run("UPDATE title_details SET fetched_at = '2020-01-01T00:00:00.000Z'");
  down = true;
  expect(await get('tt1160419')).toEqual(dune);
  down = false;
  for (const kind of ['cast', 'backdrop']) expect((await c.get(`${kind}/..%2F..%2Fsecret.key`)).status).toBe(400);
  expect((await t.client().get(`titles/${row('tt1160419').id}/details`)).status).toBe(401);
});

test('details that could not be fetched say why, and come back by themselves', async () => {
  const wall = row('tt0211915'), get = async () => (await c.get(`titles/${wall.id}/details`)).json;
  const later = () => t.run("UPDATE title_details SET fetched_at = strftime('%Y-%m-%dT%H:%M:%fZ', fetched_at, '-16 seconds')");
  t.run('DELETE FROM title_details');
  broken = '/movie/194';
  expect(await get()).toMatchObject({ problem: expect.stringMatching(/answered 500/) });
  broken = '';
  later();
  expect(await get()).toMatchObject({ problem: null, tmdbVotes: 0, cast: [] });

  // TMDB knew nothing, and then the title gets its ID from somewhere else.
  t.run('DELETE FROM title_details');
  t.run('UPDATE titles SET tmdb_id = NULL WHERE id = ?', wall.id);
  expect(await get()).toEqual({ problem: null, scores: { tomatoes: null, metacritic: null } });
  t.run('UPDATE titles SET tmdb_id = 194 WHERE id = ?', wall.id);
  expect((await get()).cast).toEqual([]);
});

test('a show whose episodes are slow says so, and has them on a later look', async () => {
  const show = row('tt0903747'), get = async () => (await c.get(`titles/${show.id}`)).json;
  await c.put('settings/tvdb', { apiKey: 'vk', pin: '12' });
  await t.idle();
  const clear = () => { t.run('DELETE FROM plays WHERE title_id = ?', show.id); t.run('DELETE FROM episodes WHERE title_id = ?', show.id); t.run("UPDATE titles SET meta_refreshed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-11 minutes'), meta_source = 'TVDB' WHERE id = ?", show.id); };
  const settled = async () => { for (;;) { const x = await get(); if (!x.refreshing) return x; await new Promise((r) => setTimeout(r, 20)); } };
  tvdbDown = false;
  let go = () => {};
  hold = new Promise((r) => { go = r; });
  clear();
  expect(await get()).toMatchObject({ refreshing: true, episodes: [] });
  expect(await get()).toMatchObject({ refreshing: true });
  go(); hold = undefined;
  const done = await settled();
  expect(done.episodes.length).toBeGreaterThan(0);
  expect(done.problem).toBeNull();
  // A source that is down is named, and asked again after ten minutes rather than a week.
  tvdbDown = true; clear();
  await get();
  expect(await settled()).toMatchObject({ episodes: [], problem: expect.stringMatching(/answered 500/) });
  tvdbDown = false; clear();
  await get();
  expect(await settled()).toMatchObject({ problem: null });
  expect((await get()).episodes.length).toBeGreaterThan(0);
});
