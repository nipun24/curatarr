import { strToU8, zipSync } from 'fflate';
import { beforeAll, expect, test } from 'vitest';
import { admin, boot, seedCatalog } from './helpers.ts';

const t = await boot();
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { c = await admin(t); await seedCatalog(t); });
const { parseUpload, date } = await import('../src/importers/parse.ts');

const zip = (f: Record<string, unknown>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, strToU8(typeof v === 'string' ? v : JSON.stringify(v))]))));
const read = async (name: string, data: Buffer | string, q = '') => {
  const r = await t.upload(c, name, data, q);
  expect(r.status, r.text).toBe(200);
  await t.idle();
  return (await c.get(`imports/${r.json.id}`)).json;
};
const confirm = async (i: number) => {
  const r = await c.post(`imports/${i}/apply`);
  expect(r.status, r.text).toBe(200);
  await t.idle();
  return (await c.get(`imports/${i}`)).json;
};
/** Uploads and confirms. The preview has to predict the result exactly, so every test here checks that too. */
const load = async (name: string, data: Buffer | string, q = '') => {
  const before = await read(name, data, q);
  if (before.status === 'failed') return { ...before, result: null };
  expect(before.status).toBe('ready');
  const after = await confirm(before.id);
  const { listItems: _a, ...predicted } = before.summary, { listItems: _b, ...happened } = after.report;
  expect(predicted).toMatchObject(happened);
  return { ...after, result: after.report };
};
const snapshot = () => JSON.stringify([
  t.all('SELECT title_id, episode_id, watched_at, source FROM plays ORDER BY title_id, episode_id, watched_at'), t.all('SELECT * FROM user_titles ORDER BY title_id'),
  t.all('SELECT name, mode FROM lists ORDER BY name'), t.all('SELECT list_id, title_id FROM list_items ORDER BY list_id, title_id'),
]);
const id = (imdb: string) => t.get<any>('SELECT id FROM titles WHERE imdb_id = ?', imdb).id;
const state = async (imdb: string) => (await c.get(`titles/${id(imdb)}`)).json.state;
const reset = () => { for (const x of ['import_changes', 'plays', 'removed_plays', 'user_titles', 'list_items', 'lists']) t.run(`DELETE FROM ${x}`); };

test('IMDb ratings, watchlist and custom lists', async () => {
  const csv = `Const,Your Rating,Date Rated,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year,Genres,Num Votes,Release Date,Directors
tt0111161,10,2021-05-02,The Shawshank Redemption,The Shawshank Redemption,u,Movie,9.3,142,1994,Drama,1,1994-01-01,X
tt0903747,9,2021-05-03,Breaking Bad,Breaking Bad,u,TV Series,9.5,45,2008,"Crime, Drama",1,2008-01-01,
tt0959621,9,2021-05-03,Pilot,Pilot,u,TV Episode,9,45,2008,Drama,1,2008-01-01,`;
  const j = await load('ratings.csv', csv);
  expect(j.result).toMatchObject({ source: 'IMDb', plays: 1, ratings: 2, skippedCount: 1 });
  expect(await state('tt0111161')).toMatchObject({ rating: 10, plays: 1 });
  expect(await state('tt0903747')).toMatchObject({ rating: 9, plays: 0 });
  expect((await load('ratings.csv', csv)).result).toMatchObject({ plays: 0, duplicates: 1 });
  reset();
  expect((await load('ratings.csv', csv, '?ratingsAsWatched=false')).result.plays).toBe(0);

  const list = 'Position,Const,Created,Modified,Description,Title,Original Title,URL,Title Type,IMDb Rating,Runtime (mins),Year\n1,tt1160419,2022-01-01,2022-01-01,,Dune,Dune,u,Movie,8,155,2021';
  await load('WATCHLIST.csv', list);
  expect((await state('tt1160419')).watchlist).toBe(true);
  expect((await load('best-sci-fi.csv', list)).result.listItems).toBe(1);
  expect((await c.get('lists')).json[0]).toMatchObject({ name: 'best sci fi', items: 1, mode: 'static' });
});

test('Trakt archive', async () => {
  reset();
  const movie = { title: 'Dune', year: 2021, ids: { trakt: 1, imdb: 'tt1160419', tmdb: 438631 } };
  const show = { title: 'Breaking Bad', year: 2008, ids: { trakt: 2, tvdb: 81189, imdb: 'tt0903747' } };
  const data = zip({
    'watched-history-1.json': [{ id: 1, watched_at: '2023-01-05T20:00:00.000Z', type: 'movie', movie }, { id: 2, watched_at: '2023-01-06T20:00:00.000Z', type: 'episode', episode: { season: 1, number: 2 }, show }],
    'watched-movies-1.json': [{ plays: 1, last_watched_at: '2023-01-05T20:00:00.000Z', movie }],
    'ratings-movies-1.json': [{ rated_at: '2023-01-05T21:00:00.000Z', rating: 8, type: 'movie', movie }],
    'ratings-episodes-1.json': [{ rated_at: '2023-01-05T21:00:00.000Z', rating: 8, type: 'episode', show, episode: {} }],
    'lists-watchlist.json': [{ listed_at: '2023-02-01T00:00:00.000Z', type: 'movie', movie: { title: 'Amélie', year: 2001, ids: { imdb: 'tt0211915' } } }],
    'lists-lists.json': [{ name: 'Desert films', ids: { trakt: 77, slug: 'desert-films' } }],
    'lists-list-77-desert-films.json': [{ rank: 1, type: 'movie', movie }],
  });
  expect((await load('trakt.zip', data, '?ratingsAsWatched=true')).result).toMatchObject({ source: 'Trakt', plays: 2, ratings: 1, watchlist: 1, listItems: 1, skippedCount: 1 });
  expect((await load('trakt.zip', data)).result.plays).toBe(0);
  expect((await c.get('lists')).json[0].name).toBe('Desert films');
});

test('TV Time archive', async () => {
  reset();
  const data = zip({
    'tracking-prod-records-v2.csv': `key,s_id,series_name,season_number,episode_number,ep_id,is_followed,is_archived,created_at
user-series-1,81189,Breaking Bad,,,,true,false,2019-01-01 10:00:00
watch-episode-1,81189,Breaking Bad,1,1,349232,,,2019-01-02 10:00:00
rewatch-episode-1,81189,Breaking Bad,1,1,349232,,,2020-01-02 10:00:00
user-series-2,73244,The Office (US),,,,true,true,2019-01-01 10:00:00
watch-episode-9,424242,Unlisted Show,3,4,1,,,2019-01-02 10:00:00
user-series-3,424243,Never Started,,,,true,false,2019-03-01 10:00:00`,
    'tracking-prod-records.csv': `type,movie_name,release_date,created_at,updated_at,series_name
watch,Dune,2021-09-15 00:00:00,2021-10-01 10:00:00,2021-10-01 10:00:00,
towatch,Dune,2021-09-15 00:00:00,2021-09-01 10:00:00,2021-09-01 10:00:00,
towatch,Amélie,2001-04-25 00:00:00,2021-09-01 10:00:00,2021-09-01 10:00:00,
watch,A Film Nobody Knows,1999-04-25 00:00:00,2021-09-01 10:00:00,2021-09-01 10:00:00,`,
  });
  const r = (await load('gdpr-data.zip', data)).result;
  expect(r).toMatchObject({ source: 'TV Time', plays: 4, watchlist: 2, shows: 1, skippedCount: 1 });
  expect(r.skipped[0]).toMatchObject({ title: 'A Film Nobody Knows (1999)' });
  expect(await state('tt0903747')).toMatchObject({ watchlist: false, plays: 2 });
  expect((await state('tt0386676')).dropped).toBe(true);
  // A show with a TVDB ID is kept even though the catalogue does not know it yet.
  expect(t.get<any>('SELECT title FROM titles WHERE tvdb_id = 424242').title).toBe('Unlisted Show');
  // Followed there: one that was never started goes on the watchlist, until it is watched.
  const never = t.get<any>('SELECT id FROM titles WHERE tvdb_id = 424243').id, planned = async () => (await c.get(`titles/${never}`)).json.state.watchlist;
  expect(await planned()).toBe(true);
  expect((await load('gdpr-data.zip', data)).result.plays).toBe(0);
  const { addPlay } = await import('../src/tracking.ts'), { ensureEpisode } = await import('../src/titles.ts');
  addPlay({ userId: 1, titleId: never, episodeId: ensureEpisode(never, 1, 1), at: '2018-01-01T00:00:00.000Z', source: 'manual' });
  await c.put(`titles/${never}/state`, { watchlist: false });
  expect((await load('gdpr-data.zip', data)).result.watchlist).toBe(1);
  expect(await planned()).toBe(false);
});

test('Letterboxd and Simkl', async () => {
  reset();
  const lb = zip({
    'diary.csv': 'Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n2022-01-02,Dune,2021,u,4.5,,,2022-01-01',
    'watched.csv': 'Date,Name,Year,Letterboxd URI\n2022-01-02,Dune,2021,u\n2022-01-03,Amélie,2001,u',
    'ratings.csv': 'Date,Name,Year,Letterboxd URI,Rating\n2022-01-02,Dune,2021,u,4.5',
    'watchlist.csv': 'Date,Name,Year,Letterboxd URI\n2022-01-02,The Shawshank Redemption,1994,u',
  });
  expect((await load('letterboxd.zip', lb)).result).toMatchObject({ source: 'Letterboxd', plays: 2, ratings: 1, watchlist: 1, skippedCount: 0 });
  expect((await state('tt1160419')).rating).toBe(9);
  reset();
  const sk = JSON.stringify({ shows: [{ status: 'watching', user_rating: 7, last_watched_at: '2022-01-01T00:00:00Z', show: { title: 'Breaking Bad', year: 2008, ids: { tvdb: '81189' } }, seasons: [{ number: 1, episodes: [{ number: 1 }, { number: 2, watched_at: '2022-01-01T00:00:00Z' }] }] }], movies: [{ status: 'completed', last_watched_at: null, movie: { title: 'Dune', year: 2021, ids: { imdb: 'tt1160419' } } }] });
  expect((await load('simkl.json', sk)).result).toMatchObject({ source: 'Simkl', plays: 3, ratings: 1 });
  expect((await load('simkl.json', sk)).result).toMatchObject({ plays: 0, duplicates: 3 }); // undated entries do not pile up
});

test('an export can be imported again without loss', async () => {
  await c.put(`titles/${id('tt0211915')}/state`, { watchlist: true, rating: 8 });
  await c.post('lists', { name: 'Smart', mode: 'smart', kind: 'movie', rules: { kind: 'movie', yearMin: 2000 } });
  const before = { ...t.get<any>('SELECT count(*) n, min(watched_at) a, max(watched_at) b FROM plays') };
  const out = (await c.get('export.json')).text;
  reset();
  const r = (await load('curatarr-export.json', out)).result;
  expect(r.skippedCount).toBe(0);
  expect({ ...t.get<any>('SELECT count(*) n, min(watched_at) a, max(watched_at) b FROM plays') }).toEqual(before);
  expect(await state('tt0211915')).toMatchObject({ watchlist: true, rating: 8 });
  expect((await c.get('lists')).json[0]).toMatchObject({ name: 'Smart', mode: 'smart' });
});

test('bad files produce a useful error', async () => {
  expect((await load('x.csv', 'a,b\n1,2')).error).toMatch(/not recognised/);
  expect((await load('x.zip', zip({ 'readme.txt': 'hi' }))).error).toMatch(/no CSV or JSON/);
  expect((await load('x.json', '{"broken"')).error).toMatch(/not valid JSON/);
  expect((await load('x.json', JSON.stringify({ format: 'curatarr', items: [{ kind: 'x', title: { a: 1 }, ids: 'no', watchedAt: 'never' }] }))).status).toBe('done');
});

test('dates', () => {
  expect(date('2021-03-04 12:33:01')).toBe('2021-03-04T12:33:01.000Z');
  expect(date('2021-03-04')).toBe('2021-03-04T12:00:00.000Z');
  expect(date('1614861181')).toBe('2021-03-04T12:33:01.000Z');
  expect(date('0000-00-00')).toBeUndefined();
  expect(date('rubbish')).toBeUndefined();
  expect(parseUpload('a.csv', Buffer.from('\uFEFFtitle,year,watched\nDune,2021,yes')).items[0]).toMatchObject({ watched: true, year: 2021 });
});

const ep = (n: number, at: string) => `watch-episode-${n},81189,Breaking Bad,1,${n},1,,,${at}`;
const tv = (...rows: string[]) => ['key,s_id,series_name,season_number,episode_number,ep_id,is_followed,is_archived,created_at', ...rows].join('\n');

test('a preview changes nothing, and can be discarded', async () => {
  reset();
  const before = snapshot();
  const titles = t.get<any>('SELECT count(*) n FROM titles').n;
  const i = await read('tracking-prod-records-v2.csv', tv(ep(1, '2020-01-01 10:00:00'), 'watch-episode-9,515151,Brand New Show,1,1,1,,,2020-01-01 10:00:00'));
  expect(i).toMatchObject({ status: 'ready', source: 'TV Time', canUndo: false, summary: { plays: 2, titles: { id: 1, new: 1, name: 0, none: 0 } } });
  expect(snapshot()).toBe(before);
  expect(t.get<any>('SELECT count(*) n FROM titles').n).toBe(titles);
  expect((await c.del(`imports/${i.id}`)).status).toBe(200);
  expect((await c.get(`imports/${i.id}`)).status).toBe(404);
  expect((await import('node:fs')).readdirSync(`${t.dir}/uploads`)).toEqual([]);
});

test('matches can be corrected or left out before importing', async () => {
  reset();
  const i = await read('list.csv', 'title,year,watched_at\nDune,2021,2022-01-01\nDuna,2021,2022-01-02\nAmélie,2001,2022-01-03\nNo Such Film,1999,2022-01-04');
  expect((await c.get(`imports/${i.id}/matches`)).json.items.map((x: any) => x.title)).toEqual(['Duna', 'No Such Film']); // clear matches need no checking
  const seen = (await c.get(`imports/${i.id}/matches?show=all`)).json;
  expect(seen.items.map((x: any) => [x.title, x.how, x.match?.imdbId ?? null])).toEqual([['Duna', 'none', null], ['No Such Film', 'none', null], ['Dune', 'name', 'tt1160419'], ['Amélie', 'name', 'tt0211915']]);
  const set = (title: string, titleId?: number | null) => c.put(`imports/${i.id}/matches/${seen.items.find((x: any) => x.title === title).index}`, { titleId });
  expect((await set('Duna', id('tt0903747'))).status).toBe(400); // a show cannot stand in for a movie
  await set('Duna', id('tt0087182'));
  await set('Amélie', null);
  await set('Dune', null);
  await set('Dune'); // changed their mind
  const done = await confirm(i.id);
  expect(done.report).toMatchObject({ plays: 2, skippedCount: 2 });
  expect(done.report.skipped.map((x: any) => x.reason).sort()).toEqual(['Left out by you', 'No match in the catalogue']);
  expect((await state('tt0087182')).plays).toBe(1);
  expect((await state('tt1160419')).plays).toBe(1);
  expect((await state('tt0211915')).plays).toBe(0);
  expect((await c.post(`imports/${i.id}/apply`)).status).toBe(409);
});

test('TV Time records without a release date are still matched', async () => {
  reset();
  const head = 'uuid,type,movie_name,release_date,created_at,updated_at,watch_date';
  const none = '0001-01-01 00:00:00';
  const i = await read('tracking-prod-records.csv', [head,
    `a,watch,Amélie,${none},2019-09-04 04:37:31,2019-09-04 04:37:31,`,
    `b,watch,Dune,${none},2019-09-04 04:37:31,2019-09-04 04:37:31,`, // two films, but only one was out by 2019
    `c,watch,The Shawshank Redemption,${none},2019-09-04 04:37:31,2019-09-04 04:37:31,`,
    'c,follow,The Shawshank Redemption,1994-09-23 00:00:00,2022-01-01 10:00:00,2022-01-01 10:00:00,'].join('\n'));
  const all = (await c.get(`imports/${i.id}/matches?show=all`)).json.items;
  expect(Object.fromEntries(all.map((x: any) => [x.title, [x.year, x.how, x.match.imdbId]]))).toEqual({
    'Amélie': [null, 'name', 'tt0211915'], Dune: [null, 'name', 'tt0087182'], 'The Shawshank Redemption': [1994, 'name', 'tt0111161'],
  });
  expect(i.summary).toMatchObject({ plays: 3, watchlist: 0 });
  await c.del(`imports/${i.id}`);

  // With nothing to tell them apart, the better known one is a guess, and is listed for checking.
  const g = await read('films.csv', 'title,watched\nDune,yes');
  expect((await c.get(`imports/${g.id}/matches`)).json.items).toMatchObject([{ how: 'guess', match: { imdbId: 'tt1160419' } }]);
  expect((await confirm(g.id)).report.plays).toBe(1);
  expect((await state('tt1160419')).plays).toBe(1);
  // Outside imports nobody would see the guess, so there is none.
  expect((await c.post('scrobble', { type: 'movie', title: 'Dune' })).status).toBe(404);
});

test('undo puts everything back, except what changed since', async () => {
  reset();
  const shaw = id('tt0111161'), dune = id('tt1160419'), amelie = id('tt0211915');
  await c.put(`titles/${shaw}/state`, { rating: 4, watchlist: true });
  await c.put(`titles/${dune}/state`, { watchlist: true });
  await c.post(`titles/${amelie}/plays`, { watchedAt: '2019-01-01T00:00:00.000Z' });
  const before = snapshot();
  const file = zip({
    'ratings.csv': 'Const,Your Rating,Date Rated,Title,Title Type,Year\ntt0111161,10,2099-05-02,The Shawshank Redemption,Movie,1994\ntt1160419,8,2021-05-02,Dune,Movie,2021',
    'noir.csv': 'Position,Const,Created,Title,Title Type,Year\n1,tt0211915,2022-01-01,Amélie,Movie,2001',
  });
  const first = await load('imdb.zip', file);
  expect(await state('tt0111161')).toMatchObject({ rating: 10, watchlist: false, plays: 1 });
  expect(first.canUndo).toBe(true);
  expect((await c.post(`imports/${first.id}/undo`)).json).toEqual({ plays: 2 });
  expect(snapshot()).toBe(before);
  expect((await c.post(`imports/${first.id}/undo`)).status).toBe(409);

  // Undoing does not count as deleting: the same file can be imported again.
  const second = await load('imdb.zip', file);
  expect(second.result.plays).toBe(2);
  await c.put(`titles/${shaw}/state`, { rating: 7 });
  await c.post(`lists/${t.get<any>("SELECT id FROM lists WHERE name = 'noir'").id}/items`, { titleId: dune });
  await c.post(`imports/${second.id}/undo`);
  expect(await state('tt0111161')).toMatchObject({ rating: 7, plays: 0 }); // the newer rating stays
  expect((await c.get('lists')).json).toMatchObject([{ name: 'noir', items: 1 }]); // and so does the list, with the title added by hand
  expect((await state('tt1160419')).rating).toBeNull();
});

test('imports belong to one person', async () => {
  const i = await read('a.csv', 'title,year,watched\nDune,2021,yes');
  await c.post('users', { username: 'erin', password: 'erin password' });
  const e = t.client();
  await e.post('auth/login', { username: 'erin', password: 'erin password' });
  for (const r of [await e.get(`imports/${i.id}`), await e.get(`imports/${i.id}/matches`), await e.post(`imports/${i.id}/apply`), await e.post(`imports/${i.id}/undo`), await e.del(`imports/${i.id}`)]) expect(r.status).toBe(404);
});

test('statistics use the viewer\'s own time zone', async () => {
  reset();
  const at = (imdb: string, watchedAt: string) => c.post(`titles/${id(imdb)}/plays`, { watchedAt });
  await at('tt1160419', '2023-12-31T20:00:00.000Z'); // already 2024 in Kolkata
  await at('tt1160419', '2024-03-05T12:00:00.000Z');
  await c.post('scrobble', { type: 'episode', tvdb: 81189, season: 1, episode: 1, watchedAt: '2024-03-06T12:00:00.000Z' });
  const s = async (q: string) => (await c.get(`statistics?${q}`)).json;
  const india = await s('zone=Asia/Kolkata&year=2024');
  expect(india.totals).toMatchObject({ movies: 2, episodes: 1, minutes: 155 * 2 + 45, activeDays: 3, shows: 1 });
  expect(india.days[0]).toEqual({ date: '2024-01-01', plays: 1 });
  expect(india).toMatchObject({ from: '2024-01-01', to: '2024-12-31' });
  expect(india.rewatched).toMatchObject([{ title: 'Dune', plays: 2 }]);
  expect((await s('zone=UTC&year=2024')).totals.movies).toBe(1);
  const ever = await s('zone=UTC');
  expect(ever.years).toEqual([2024, 2023]);
  expect(ever.totals.movies).toBe(2);
  expect(ever.days).toEqual([]); // the grid covers the past year only, and the totals cover everything
  const at_ = new Date().toISOString();
  await at('tt1160419', at_);
  const recent = await s('zone=UTC');
  expect(recent.days).toEqual([{ date: at_.slice(0, 10), plays: 1 }]);
  expect(recent.to >= at_.slice(0, 10)).toBe(true);
  expect((await c.get('statistics?zone=Mars/Base')).status).toBe(400);
});
