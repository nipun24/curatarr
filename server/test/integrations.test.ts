import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

const library: any[] = [{ id: 1, tmdbId: 278, imdbId: 'tt0111161', title: 'The Shawshank Redemption', year: 1994, titleSlug: '278', hasFile: true, monitored: true, images: [] }];
let excluded: any[] = [];
let exclusionsDown = false;
const radarr = await mock((r) => {
  if (r.headers['x-api-key'] !== 'rk') return { status: 401, body: { error: 'Unauthorized' } };
  const p = r.url.replace('/api/v3', '');
  if (p === '/system/status') return { body: { appName: 'Radarr', version: '5' } };
  if (p === '/qualityprofile') return { body: [{ id: 4, name: 'HD' }] };
  if (p === '/rootfolder') return { body: [{ path: '/movies', freeSpace: 1 }] };
  if (p === '/tag') return { body: [] };
  if (p === '/exclusions') return exclusionsDown ? { status: 500, body: {} } : { body: excluded };
  if (p === '/movie' && r.method === 'GET') return { body: library };
  if (p === '/movie') { const m = JSON.parse(r.body); const made = { ...m, id: library.length + 1, hasFile: false }; library.push(made); return { status: 201, body: made }; }
  const tmdb = p.match(/lookup\/tmdb\?tmdbId=(\d+)/)?.[1] ?? (p.includes('tt0087182') ? '841' : undefined);
  if (tmdb) return { body: { title: `Film ${tmdb}`, tmdbId: Number(tmdb), images: [{ coverType: 'poster', remoteUrl: 'http://x/p.jpg' }], titleSlug: tmdb, ratings: { imdb: { value: 8 }, rottenTomatoes: { value: 83 }, metacritic: { value: 74 }, trakt: { value: 0 } } } };
  return undefined;
});
const plexHistory: any[] = [
  { type: 'movie', title: 'Dune', ratingKey: '10', viewedAt: 1700000000, accountID: 1 },
  { type: 'episode', title: 'Pilot', grandparentTitle: 'Breaking Bad', grandparentKey: '/library/metadata/20', parentIndex: 1, index: 1, viewedAt: 1700100000, accountID: 1 },
  { type: 'movie', title: 'Amélie', ratingKey: '11', viewedAt: 1700200000, accountID: 2 },
  { type: 'movie', title: 'Deleted Home Video', viewedAt: 1700300000, accountID: 1 },
  { type: 'track', title: 'Song', viewedAt: 1700300001, accountID: 1 },
];
const plexLibrary: Record<string, any[]> = {
  1: [{ ratingKey: '10', title: 'Dune', slug: 'dune-2021', Guid: [{ id: 'imdb://tt1160419' }] }, { ratingKey: '12', title: 'Amélie', guid: 'local://12' }, { ratingKey: '13', title: 'Dune', Guid: [{ id: 'imdb://tt1160419' }] }],
  2: [{ ratingKey: '20', title: 'Breaking Bad', guid: 'com.plexapp.agents.thetvdb://81189?lang=en' }],
};
let onHistory: (() => Promise<unknown>) | undefined;
const plex = await mock(async (r) => {
  if (r.headers['x-plex-token'] !== 'pt') return { status: 401, body: {} };
  const c = (o: object) => ({ body: { MediaContainer: o } });
  if (r.url === '/') return c({ friendlyName: 'Den', machineIdentifier: 'm1' });
  if (r.url === '/accounts') return c({ Account: [{ id: 0, name: '' }, { id: 1, name: 'alice' }, { id: 2, name: 'kid' }] });
  if (r.url.startsWith('/status/sessions/history')) { const f = onHistory; onHistory = undefined; await f?.(); const s = Number(new URL(r.url, 'http://x').searchParams.get('X-Plex-Container-Start')); return c({ totalSize: plexHistory.length, size: 2, Metadata: plexHistory.slice(s, s + 2) }); }
  if (r.url === '/library/sections') return c({ Directory: [{ key: '1', type: 'movie' }, { key: '2', type: 'show' }, { key: '3', type: 'artist' }] });
  if (r.url.startsWith('/library/sections/')) {
    const u = new URL(r.url, 'http://x'), all = plexLibrary[u.pathname.split('/')[3]!] ?? [], s = Number(u.searchParams.get('X-Plex-Container-Start'));
    return c({ totalSize: all.length, Metadata: all.slice(s, s + 1) });
  }
  if (r.url.startsWith('/library/metadata/10')) return c({ Metadata: [{ title: 'Dune', year: 2021, rating: 7.4, ratingImage: 'imdb://image.rating', Rating: [{ image: 'imdb://image.rating', value: 8, type: 'audience' }, { image: 'rottentomatoes://image.rating.ripe', value: 8.4, type: 'critic' }, { image: 'rottentomatoes://image.rating.upright', value: 9, type: 'audience' }], Guid: [{ id: 'imdb://tt1160419' }, { id: 'tmdb://438631' }] }] });
  if (r.url.startsWith('/library/metadata/20')) return c({ Metadata: [{ title: 'Breaking Bad', Guid: [{ id: 'tvdb://81189' }] }] });
  return undefined;
});
let remote: { status?: number; body: unknown } = { body: [] };
const lists = await mock(() => remote);

const t = await boot({ ALLOW_PRIVATE_LIST_URLS: 'true' });
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { c = await admin(t); await seedCatalog(t); });
const id = (imdb: string) => t.get<any>('SELECT id FROM titles WHERE imdb_id = ?', imdb).id;
const sync = async () => { const { enqueue } = await import('../src/jobs.ts'); const j = enqueue('arr.sync'); await t.idle(); return t.job(j.id); };
const preview = async (rules: object) => (await c.post('lists/preview', { rules })).json;

test('rules filter, sort and bind values safely', async () => {
  const titles = async (r: object) => (await preview(r)).items.map((x: any) => `${x.title} ${x.year}`);
  expect(await titles({ kind: 'movie', sort: 'votes', limit: 2 })).toEqual(['The Shawshank Redemption 1994', 'Dune 2021']);
  expect(await titles({ kind: 'movie', genresAny: ['Action'], genresNone: ['Sci-Fi'] })).toEqual(['Dune 2021']);
  expect(await titles({ kind: 'movie', languages: ['fr'] })).toEqual(['Amélie 2001']);
  expect(await titles({ kind: 'movie', titleHas: '%' })).toEqual([]);
  expect(await titles({ kind: 'show', ratingMin: 9, ended: true, sort: 'rating' })).toEqual(['Breaking Bad 2008', 'The Office 2005']);
  // The weighted score keeps a handful of perfect votes from outranking well-known films.
  expect((await titles({ kind: 'movie', sort: 'weighted' }))[0]).toBe('The Shawshank Redemption 1994');
  expect((await c.post('lists/preview', { rules: { kind: 'movie', genresAny: ["x') OR 1=1 --"] } })).status).toBe(400);
});

let instance = 0, listId = 0;
test('connecting Radarr checks it and hides the key', async () => {
  const body = { type: 'radarr', name: 'Radarr', url: radarr.url, qualityProfileId: 4, rootFolder: '/movies' };
  expect((await c.post('arr', { ...body, apiKey: 'bad' })).json.error).toMatch(/rejected/);
  expect((await c.post('arr/test', { type: 'sonarr', url: radarr.url, apiKey: 'rk' })).json.error).toMatch(/belongs to Radarr/);
  const r = await c.post('arr', { ...body, apiKey: 'rk' });
  expect(r.status, r.text).toBe(200);
  expect(r.text).not.toContain('rk"');
  instance = r.json.id;
  await t.idle();
  expect((await c.get(`titles/${id('tt0111161')}`)).json.library[0]).toMatchObject({ name: 'Radarr', hasFile: 1 });
  const held = async () => (await c.get(`titles/${id('tt0111161')}`)).json.library[0];
  expect((await held()).link).toBe(`${radarr.url}/movie/278`);
  // From inside Docker the address can be one that no browser reaches.
  expect((await c.put(`arr/${instance}`, { ...body, webUrl: 'https://radarr.example.com/base/' })).json.webUrl).toBe('https://radarr.example.com/base/');
  expect((await held()).link).toBe('https://radarr.example.com/base/movie/278');
  expect((await c.put(`arr/${instance}`, { ...body, webUrl: 'javascript:alert(1)' })).status).toBe(400);
  await c.put(`arr/${instance}`, body);
  // A saved key must not be sent to a new address.
  expect((await c.post('arr/test', { id: instance, type: 'radarr', url: lists.url })).status).toBe(400);
  expect((await c.put(`arr/${instance}`, { ...body, url: lists.url })).status).toBe(400);
});

test('a movie sent to Radarr can be opened there at once, by administrators', async () => {
  const dune = id('tt0087182'), of = async (as = c) => (await as.get(`titles/${dune}`)).json.library;
  expect(await of()).toEqual([]);
  expect((await c.post(`titles/${dune}/send`, { instanceId: instance })).status).toBe(200);
  expect(await of()).toMatchObject([{ name: 'Radarr', hasFile: 0, link: `${radarr.url}/movie/841` }]);
  await c.post('users', { username: 'erin', password: 'erin password', role: 'user' });
  const e = t.client();
  await e.post('auth/login', { username: 'erin', password: 'erin password' });
  expect(await of(e)).toMatchObject([{ name: 'Radarr', link: null }]);
  t.run("DELETE FROM users WHERE username = 'erin'");
  library.pop(); await c.post('jobs/arr.sync/run'); await t.idle();
  t.run('DELETE FROM arr_pushes');
  expect(await of()).toEqual([]);
});

test('lists are added once, within the limit, and respect exclusions', async () => {
  const made = await c.post('lists', { name: 'Big films', mode: 'smart', kind: 'movie', rules: { kind: 'movie', votesMin: 100000, sort: 'votes' } });
  listId = made.json.id;
  expect(made.json.items).toBe(4);
  await c.put(`lists/${listId}/targets`, { targets: [{ instanceId: instance, maxPerRun: 1 }] });
  exclusionsDown = true;
  expect((await sync()).error).toMatch(/nothing was added/);
  expect(library.length).toBe(1);
  exclusionsDown = false;
  excluded = [{ tmdbId: 194 }];
  await sync();
  expect(library.map((m) => m.tmdbId)).toEqual([278, 438631]);
  expect(library[1]).toMatchObject({ qualityProfileId: 4, rootFolderPath: '/movies', monitored: true, addOptions: { searchForMovie: false } });
  await sync();
  expect(library.map((m) => m.tmdbId)).toEqual([278, 438631, 841]); // found by its IMDb ID
  library.splice(1, 1); // somebody deletes it in Radarr
  await sync();
  expect(library.map((m) => m.tmdbId)).toEqual([278, 841]);
});

test('feeds match what Radarr and Sonarr parse', async () => {
  const token = (await c.get(`lists/${listId}`)).json.feedToken;
  const anon = t.client();
  expect((await anon.get(`/feeds/${token}/radarr.json`)).json[0]).toMatchObject({ id: 278, title: 'The Shawshank Redemption', imdb_id: 'tt0111161' });
  expect((await anon.get(`/feeds/${token}/sonarr.json`)).status).toBe(400);
  expect((await anon.get('/feeds/nope/radarr.json')).status).toBe(404);
  const show = (await c.post('lists', { name: 'Shows', mode: 'smart', kind: 'show', rules: { kind: 'show' } })).json;
  expect((await anon.get(`/feeds/${show.feedToken}/sonarr.json`)).json).toContainEqual({ title: 'Breaking Bad', tvdbId: 81189, tmdbId: 1396, imdbId: 'tt0903747' });
  const { feedToken } = (await c.post(`lists/${show.id}/feed-token`)).json;
  expect((await anon.get(`/feeds/${show.feedToken}/sonarr.json`)).status).toBe(404);
  expect((await anon.get(`/feeds/${feedToken}/sonarr.json`)).status).toBe(200);
});

test('a remote list survives its source breaking', async () => {
  remote = { body: [{ title: 'Dune', imdb_id: 'tt1160419', mediatype: 'movie' }, { title: 'Breaking Bad', tvdb_id: 81189, mediatype: 'show' }, { id: 194, title: 'Amélie' }] };
  const l = (await c.post('lists', { name: 'MDB', mode: 'remote', kind: 'movie', url: `${lists.url}/x.json` })).json;
  expect(l.items).toBe(2);
  for (const broken of [{ status: 500, body: {} }, { body: [] }, { body: '<html>sold!</html>' }]) {
    remote = broken;
    expect((await c.post(`lists/${l.id}/refresh`)).status).toBeGreaterThanOrEqual(400);
    const now = (await c.get(`lists/${l.id}`)).json;
    expect(now.items).toBe(2);
    expect(now.error).toBeTruthy();
  }
  // Lists can build on other lists.
  expect((await preview({ kind: 'movie', fromLists: [listId], notInLists: [l.id], sort: 'votes' })).items.map((x: any) => x.imdbId)).toEqual(['tt0111161', 'tt0087182']);
  const self = await c.put(`lists/${listId}`, { name: 'x', rules: { kind: 'movie', fromLists: [listId] } });
  expect(self.status).toBe(400);
});

test('rules nest, and any group can ask for all or any of its parts', async () => {
  const run = async (advanced: object, more: object = {}) => (await preview({ kind: 'movie', sort: 'votes', advanced, ...more })).items.map((x: any) => x.imdbId);
  // French comedies, or anything rated 9 and up.
  const tree = { match: 'any', rules: [{ match: 'all', rules: [{ field: 'language', op: 'any', value: ['fr'] }, { field: 'genre', op: 'any', value: ['Comedy'] }] }, { field: 'rating', op: 'gte', value: 9 }] };
  expect(await run(tree)).toEqual(['tt0111161', 'tt0211915', 'tt9000001']);
  expect(await run(tree, { votesMin: 1000 })).toEqual(['tt0111161', 'tt0211915']); // the simple filters still apply to everything
  expect(await run({ match: 'all', rules: [{ field: 'genre', op: 'all', value: ['Action', 'Adventure'] }, { field: 'genre', op: 'none', value: ['Sci-Fi'] }] })).toEqual(['tt1160419']);
  expect(await run({ match: 'all', rules: [{ field: 'title', op: 'has', value: 'dun' }, { field: 'year', op: 'eq', value: 1984 }] })).toEqual(['tt0087182']);
  const everything = await run({ match: 'any', rules: [] });
  expect(everything.length).toBe(5); // an unfinished group has no effect
  expect(await run({ match: 'any', rules: [{ match: 'all', rules: [] }] })).toEqual(everything);
  for (const bad of [{ field: 'sql', op: 'eq', value: 1 }, { field: 'year', op: 'any', value: [1] }, { field: 'genre', op: 'any', value: [] }, { field: 'genre', op: 'any', value: ["x') OR 1=1 --"] }]) {
    expect((await c.post('lists/preview', { rules: { kind: 'movie', advanced: { match: 'all', rules: [bad] } } })).status).toBe(400);
  }
  let deep: object = { match: 'all', rules: [] };
  for (let i = 0; i < 6; i++) deep = { match: 'all', rules: [deep] };
  expect((await c.post('lists/preview', { rules: { kind: 'movie', advanced: deep } })).status).toBe(400);
});

test('a title can be checked against each rule', async () => {
  const rules = { kind: 'movie', ratingMin: 7, hideWatched: true, advanced: { match: 'any', rules: [{ field: 'language', op: 'any', value: ['ko', 'fr'] }, { field: 'votes', op: 'gte', value: 2000000 }] } };
  const why = async (imdb: string, b: object = { rules }) => (await c.post('lists/explain', { titleId: id(imdb), ...b })).json;
  const yes = await why('tt0211915');
  expect(yes).toMatchObject({ title: 'Amélie', fits: true, position: null });
  expect(yes.reasons).toContainEqual({ text: 'IMDb rating is at least 7', ok: true, actual: '8.3' });
  expect(yes.reasons.at(-1)).toEqual({ match: 'any', ok: true, parts: [{ text: 'Language is Korean or French', ok: true, actual: 'French' }, { text: 'IMDb votes is at least 2,000,000', ok: false, actual: '800,000' }] });
  expect((await why('tt0087182')).fits).toBe(false);
  const l = (await c.post('lists', { name: 'Explained', mode: 'smart', kind: 'movie', rules })).json;
  const inList = (await c.get(`lists/${l.id}`)).json.titles.map((x: any) => x.id);
  for (const x of t.all<any>("SELECT id, imdb_id FROM titles WHERE kind = 'movie'")) {
    const e = (await c.post('lists/explain', { titleId: x.id, listId: l.id })).json;
    expect(e.fits, x.imdb_id).toBe(inList.includes(x.id)); // the explanation and the list can never disagree
    expect(e.position).toBe(inList.includes(x.id) ? inList.indexOf(x.id) + 1 : null);
  }
  await c.del(`lists/${l.id}`);
});

test('lists cannot form a loop, however long', async () => {
  const make = async (name: string, rules: object = {}) => (await c.post('lists', { name, mode: 'smart', kind: 'movie', rules: { kind: 'movie', ...rules } })).json.id as number;
  const save = (i: number, rules: object) => c.put(`lists/${i}`, { name: `l${i}`, rules: { kind: 'movie', ...rules } });
  const a = await make('a'), b = await make('b', { fromLists: [a] });
  const d = await make('d', { advanced: { match: 'any', rules: [{ match: 'all', rules: [{ field: 'list', op: 'in', value: [b] }] }] } });
  expect((await save(a, { notInLists: [b] })).json.error).toMatch(/loop/);
  expect((await save(a, { fromLists: [d] })).json.error).toMatch(/loop.*other lists/);
  expect((await save(a, { advanced: { match: 'all', rules: [{ field: 'list', op: 'not', value: [d] }] } })).json.error).toMatch(/loop/);
  expect((await save(a, { advanced: { match: 'all', rules: [{ field: 'list', op: 'in', value: [a] }] } })).json.error).toMatch(/itself/);
  expect((await save(d, { fromLists: [a, b] })).status).toBe(200); // using two lists that share a source is fine
  for (const i of [d, b, a]) await c.del(`lists/${i}`);
});

test('private lists stay private', async () => {
  await c.post('users', { username: 'dave', password: 'dave password' });
  const d = t.client();
  await d.post('auth/login', { username: 'dave', password: 'dave password' });
  expect((await d.get(`lists/${listId}`)).status).toBe(404);
  expect((await d.post('lists/preview', { rules: { kind: 'movie', fromLists: [listId] } })).status).toBe(400);
  expect((await d.post('lists/preview', { rules: { kind: 'movie', advanced: { match: 'any', rules: [{ field: 'list', op: 'in', value: [listId] }] } } })).status).toBe(400);
  expect((await d.post('lists/explain', { titleId: id('tt1160419'), listId })).status).toBe(404);
  expect((await d.put(`lists/${listId}/targets`, { targets: [] })).status).toBe(403);
  expect((await d.get('lists')).json).toEqual([]);
});

test('Plex history is read for mapped accounts and never counted twice', async () => {
  expect((await c.put('plex', { urls: [plex.url], token: 'bad' })).status).toBe(400);
  expect((await c.put('plex', { urls: ['http://127.0.0.1:9', plex.url], token: 'pt' })).json.name).toBe('Den');
  await t.idle();
  const last = () => JSON.parse(t.get<any>("SELECT result FROM jobs WHERE type = 'plex.sync' ORDER BY id DESC").result);
  expect(last()).toMatchObject({ added: 2, unmatched: 1 });
  expect((await c.get('plex')).json).toMatchObject({ from: null, missed: { total: 1, items: [{ type: 'movie', title: 'Deleted Home Video', plays: 1, accounts: 'alice' }] } });
  expect((await c.get(`titles/${id('tt1160419')}`)).json.state.plays).toBe(1);

  const dave = t.get<any>("SELECT id FROM users WHERE username = 'dave'").id;
  await c.put('plex/accounts', { accounts: [{ id: 2, userId: dave }] });
  await t.idle();
  // Everything is read again. Only the new account's film is added, matched by its unique name as Plex no longer has it.
  expect(last().added).toBe(1);
  expect(t.get<any>('SELECT count(*) n FROM plays WHERE user_id = ?', dave).n).toBe(1);
});

test('someone matched to a Plex account while the history is being read still gets their past plays', async () => {
  const dave = t.get<any>("SELECT id FROM users WHERE username = 'dave'").id;
  const n = () => t.get<any>('SELECT count(*) n FROM plays WHERE user_id = ?', dave).n;
  await c.put('plex/accounts', { accounts: [{ id: 2, userId: null }] });
  await t.idle();
  t.run('DELETE FROM plays WHERE user_id = ?', dave);
  onHistory = () => c.put('plex/accounts', { accounts: [{ id: 2, userId: dave }] }); // arrives while the sync waits for Plex
  await c.post('plex/read', {});
  await t.idle();
  expect(onHistory).toBeUndefined();
  expect(n()).toBe(1);
});

test('Plex can start from now, and read the rest later', async () => {
  const alice = t.get<any>("SELECT id FROM users WHERE username = 'alice'").id;
  const plays = () => t.get<any>("SELECT count(*) n FROM plays WHERE user_id = ? AND source = 'plex'", alice).n;
  await c.del('plex');
  expect((await c.get('plex')).json).toMatchObject({ connected: false, missed: { total: 0 } });
  t.run("DELETE FROM plays WHERE source = 'plex'");
  expect((await c.put('plex', { urls: [plex.url], token: 'pt', history: 'new' })).status).toBe(200);
  await t.idle();
  expect(plays()).toBe(0);
  expect((await c.get('plex')).json).toMatchObject({ missed: { total: 0 }, from: expect.any(String) });
  await c.put('plex/accounts', { accounts: [{ id: 1, userId: alice }] }); // reading again keeps the starting point
  await t.idle();
  expect(plays()).toBe(0);
  plexHistory.push({ type: 'episode', title: 'x', grandparentTitle: 'Unknown Show', parentIndex: 1, index: 2, viewedAt: Math.floor(Date.now() / 1000) + 5, accountID: 1 });
  await c.post('plex/read', {});
  await t.idle();
  expect((await c.get('plex')).json.missed).toMatchObject({ total: 1, items: [{ title: 'Unknown Show', season: 1, number: 2 }] });
  plexHistory.at(-1).grandparentTitle = 'Breaking Bad'; // fixed in Plex
  await c.post('plex/read', {});
  await t.idle();
  expect((await c.get('plex')).json.missed.total).toBe(0);
  expect(plays()).toBe(1);
  plexHistory.pop();
  t.run("DELETE FROM plays WHERE source = 'plex'");
  await c.post('plex/read', { everything: true });
  await t.idle();
  expect(plays()).toBe(2);
  expect((await c.get('plex')).json).toMatchObject({ from: null, missed: { total: 1 } });
  expect((await t.client().post('plex/read', {})).status).toBe(401);
});

test('unrecognised plays leave the list once marked by hand, or when dismissed', async () => {
  const missed = async () => { const m = (await c.get('plex')).json.missed; return [m.total, ...m.items.map((x: any) => `${x.title} ${x.plays}`)]; };
  const old = Math.floor(Date.now() / 1000) - 5 * 86400, add = (type: string, title: string, season: number | null, number: number | null, at = old) => t.run('INSERT INTO plex_missed (account_id, type, title, season, number, viewed_at) VALUES (1, ?, ?, ?, ?, ?)', type, title, season, number, at);
  const dune = id('tt1160419'), bad = id('tt0903747'), ep = (n: number) => t.get<any>('SELECT id FROM episodes WHERE title_id = ? AND season = 1 AND number = ?', bad, n).id;
  const alice = t.get<any>("SELECT id FROM users WHERE username = 'alice'").id;
  const before = t.all<any>('SELECT * FROM plays ORDER BY id'), clear = () => t.run('DELETE FROM plays WHERE user_id = ? AND title_id IN (?, ?)', alice, dune, bad);
  clear();
  add('movie', 'DUNE', null, null); add('episode', 'Breaking Bad', 1, 1); add('episode', 'Breaking Bad', 1, 2, old + 60);
  expect(await missed()).toEqual([4, 'Breaking Bad 2', 'DUNE 1', 'Deleted Home Video 1']);
  // A viewing from an import may be of another film with the same name.
  t.run("INSERT INTO plays (user_id, title_id, watched_at, source, created_at) VALUES (?, ?, '2022-01-01T00:00:00.000Z', 'imdb', ?)", alice, dune, t.now());
  // So may one that was marked before the play happened.
  t.run("INSERT INTO plays (user_id, title_id, watched_at, source, created_at) VALUES (?, ?, '2022-01-02T00:00:00.000Z', 'manual', '2022-01-02T00:00:00.000Z')", alice, dune);
  expect((await missed())[0]).toBe(4);
  const { playId } = (await c.post(`titles/${dune}/track`)).json;
  await c.post('episodes/watch', { ids: [ep(1)] });
  expect(await missed()).toEqual([2, 'Breaking Bad 1', 'Deleted Home Video 1']);
  await c.del(`plays/${playId}`); // taken back, so it is missing again
  expect(await missed()).toEqual([3, 'Breaking Bad 1', 'DUNE 1', 'Deleted Home Video 1']);

  const dismiss = (title: string, dismissed: boolean) => c.put('plex/missed', { type: 'movie', title, dismissed });
  await dismiss('Deleted Home Video', true);
  expect(await missed()).toEqual([2, 'Breaking Bad 1', 'DUNE 1']);
  await c.post('plex/read', {}); // starts over, and finds the home video again
  await t.idle();
  expect(await missed()).toEqual([0]);
  await dismiss('Deleted Home Video', false);
  expect(await missed()).toEqual([1, 'Deleted Home Video 1']);
  // Leaves the history as it was.
  clear(); t.run('DELETE FROM removed_plays WHERE user_id = ? AND title_id = ?', alice, dune);
  for (const p of before.filter((x) => x.user_id === alice && [dune, bad].includes(x.title_id))) t.run(`INSERT INTO plays (${Object.keys(p)}) VALUES (${Object.keys(p).map(() => '?')})`, ...Object.values(p));
  expect((await t.client().put('plex/missed', { type: 'movie', title: 'x', dismissed: true })).status).toBe(401);
});

test('titles on the Plex server link to it, for people who use it', async () => {
  const link = async (imdb: string, as = c) => (await as.get(`titles/${id(imdb)}`)).json.plex;
  const read = async () => { await c.post('jobs/plex.library/run'); await t.idle(); };
  await read();
  expect(await link('tt1160419')).toBe('https://app.plex.tv/desktop/#!/server/m1/details?key=%2Flibrary%2Fmetadata%2F10');
  expect(await link('tt0903747')).toMatch(/metadata%2F20$/); // an older agent's ID
  const app = async (imdb: string, as = c) => (await as.get(`titles/${id(imdb)}`)).json.plexApp;
  expect(await app('tt1160419')).toBe('https://watch.plex.tv/movie/dune-2021');
  expect(await app('tt0903747')).toBeNull(); // Plex gave no name for it, so phones use the web link too
  expect(await link('tt0211915')).toBeNull(); // same name as a film, but no ID, so it could be anything
  // Plex knows this server's copy best. Radarr fills in the rest, and films that are not in Plex.
  const scores = async (imdb: string) => (await c.get(`titles/${id(imdb)}/details`)).json.scores;
  expect(await scores('tt1160419')).toEqual({ tomatoes: 84, metacritic: 74 });
  expect(await scores('tt0087182')).toEqual({ tomatoes: 83, metacritic: 74 });
  expect(await scores('tt0903747')).toEqual({ tomatoes: null, metacritic: null });
  const d = t.client();
  await d.post('auth/login', { username: 'dave', password: 'dave password' });
  expect(await link('tt1160419', d)).toBeNull();
  expect(await app('tt1160419', d)).toBeNull();
  const dave = t.get<any>("SELECT id FROM users WHERE username = 'dave'").id;
  await c.put('plex/accounts', { accounts: [{ id: 2, userId: dave }] });
  expect(await link('tt1160419', d)).toMatch(/metadata%2F10$/);
  plexLibrary[1] = [];
  await read();
  expect(await link('tt1160419')).toBeNull();
  expect(await link('tt0903747')).not.toBeNull();
});

test('a deleted Plex play stays deleted', async () => {
  const dune = id('tt1160419'), bb = id('tt0903747');
  const again = async () => { const { enqueue } = await import('../src/jobs.ts'); enqueue('plex.sync'); await t.idle(); };
  const plays = async (x: number) => (await c.get(`titles/${x}`)).json.state.plays;
  plexHistory[0].viewedAt = Math.floor(Date.now() / 1000) - 3600; // recent enough for the next sync to read it again
  await c.put('plex/accounts', { accounts: [{ id: 1, userId: t.get<any>("SELECT id FROM users WHERE username = 'alice'").id }] });
  await t.idle();
  expect(await plays(dune)).toBe(2);
  await c.del(`titles/${dune}/plays`);
  await c.post('episodes/unwatch', { ids: [(await c.get(`titles/${bb}`)).json.episodes[0].id] });
  await again();
  await c.put('plex/accounts', { accounts: [] }); // reads the whole history again
  await t.idle();
  expect([await plays(dune), await plays(bb)]).toEqual([0, 0]);

  // Watching it for real afterwards counts, even within hours of the one that was deleted.
  plexHistory[0].viewedAt = Math.floor(Date.now() / 1000) + 5;
  await again();
  expect(await plays(dune)).toBe(1);
  await c.post(`titles/${dune}/plays`, { watchedAt: '2023-11-14T22:13:20.000Z' }); // and entering it by hand always works
  expect(await plays(dune)).toBe(2);
  await c.post('scrobble', { type: 'episode', tvdb: 81189, season: 1, episode: 1, watchedAt: '2023-11-16T02:00:00.000Z' });
});

test('Plex webhooks record a viewing once', async () => {
  const { webhookUrl } = (await c.get('plex')).json;
  const hook = new URL(webhookUrl).pathname;
  const send = (p: object, url = hook) => {
    const body = `--b\r\nContent-Disposition: form-data; name="payload"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(p)}\r\n--b\r\nContent-Disposition: form-data; name="thumb"; filename="t.jpg"\r\nContent-Type: image/jpeg\r\n\r\nxx\r\n--b--\r\n`;
    return t.client().call('POST', url, Buffer.from(body), { 'content-type': 'multipart/form-data; boundary=b' });
  };
  const p = { event: 'media.scrobble', Account: { id: 1, title: 'alice' }, Metadata: { type: 'episode', title: 'x', grandparentTitle: 'Breaking Bad', grandparentRatingKey: '20', parentIndex: 1, index: 2 } };
  expect((await send(p)).json.result).toBe('recorded');
  expect((await send(p)).json.result).toBe('duplicate');
  expect((await send({ ...p, event: 'media.play' })).json.result).toBe('ignored');
  expect((await send({ ...p, Account: { id: 99, title: 'guest' } })).json.result).toBe('unmapped account');
  expect((await send(p, '/api/v1/webhooks/plex/guess')).status).toBe(404);
});

test('tracking: progress, next episode, undo', async () => {
  const bb = id('tt0903747');
  const { storeShow } = await import('../src/metadata.ts');
  storeShow(t.get<any>('SELECT * FROM titles WHERE id = ?', bb), { source: 'test', status: 'Running', episodes: [1, 2, 3, 4].map((n) => ({ season: 1, number: n, name: `E${n}`, airDate: n === 4 ? '2999-01-01T00:00:00Z' : `2020-01-0${n}T00:00:00Z` })) });
  let home = (await c.get('home')).json;
  expect(home.next[0]).toMatchObject({ season: { aired: 3, watched: 2 }, backdrop: null, episode: { number: 3 } });
  // Home starts reading a title nobody opened, so let that finish first.
  const { detailsBusy } = await import('../src/details.ts');
  while (detailsBusy()) await new Promise((r) => setTimeout(r, 20));
  t.run("INSERT OR REPLACE INTO title_details VALUES (?, ?, '', ?)", bb, JSON.stringify({ about: { backdrop: 'art12.jpg' } }), new Date().toISOString());
  expect((await c.get('home')).json.next[0].backdrop).toBe('art12.jpg');
  t.run('DELETE FROM title_details WHERE title_id = ?', bb);
  const eps = (await c.get(`titles/${bb}`)).json.episodes;
  await c.post('episodes/watch', { ids: [eps[2].id], watchedAt: 'aired' });
  expect((await c.get('library/shows')).json[0]).toMatchObject({ state: 'caught-up', watchedCount: 3 });
  await c.post('episodes/unwatch', { ids: [eps[2].id] });
  home = (await c.get('home')).json;
  expect(home.next[0].episode.number).toBe(3);
  await c.put(`titles/${bb}/state`, { dropped: true });
  expect((await c.get('home')).json.next).toEqual([]);
});

test('watching something clears its watchlist entry', async () => {
  const m = id('tt0211915');
  await c.put(`titles/${m}/state`, { watchlist: true });
  await c.post(`titles/${m}/plays`, {});
  expect((await c.get(`titles/${m}`)).json.state).toMatchObject({ watchlist: false, plays: 1 });
  expect((await c.put(`titles/${m}/state`, { rating: 11 })).status).toBe(400);
});

test('scrobble API', async () => {
  const r = await c.post('scrobble', { type: 'episode', tvdb: 73244, season: 2, episode: 1 });
  expect(r.json.recorded).toBe(true);
  expect((await c.post('scrobble', { type: 'movie', title: 'Dune' })).status).toBe(404); // two films, no year
  expect((await c.post('scrobble', { type: 'episode', tvdb: 73244 })).status).toBe(400);
});

test('backups hold user data but not the catalogue, and open cleanly', async () => {
  const { createBackup } = await import('../src/backup.ts');
  const { openDb } = await import('../src/db.ts');
  const b = createBackup();
  const d = openDb(`${t.dir}/backups/${b.name}`);
  const n = (q: string) => (d.prepare(`SELECT count(*) n FROM ${q}`).get() as any).n;
  expect(n('plays')).toBe(t.get<any>('SELECT count(*) n FROM plays').n);
  expect(n('users')).toBe(2);
  expect(n("titles WHERE imdb_id = 'tt9000001'")).toBe(0);
  expect(d.pragma('foreign_key_check')).toEqual([]);
  // After a restore, refilling the catalogue must not look like a surge of new votes.
  expect(n('catalog_state')).toBe(0);
  const { refreshCatalog } = await import('../src/catalog/refresh.ts');
  await refreshCatalog(d, { cacheDir: `${t.dir}/cache`, datasetUrl: 'http://127.0.0.1:9', minVotes: 10 });
  expect(n("titles WHERE imdb_id = 'tt9000001' AND trend = 0")).toBe(1);
  expect(n('catalog_state')).toBe(1);
  d.close();
  expect((await c.get(`backups/${b.name}`)).status).toBe(200);
  expect((await c.get('backups/..%2Fcuratarr.db')).status).toBe(404);
});

test('a list can change between movies and shows', async () => {
  const shows = { body: [{ title: 'Breaking Bad', tvdb_id: 81189, imdb_id: 'tt0903747', mediatype: 'show' }] };
  const both = { body: [...shows.body, { title: 'Dune', imdb_id: 'tt1160419', mediatype: 'movie' }] };
  const url = `${lists.url}/k.json`;
  // A list of shows, added as movies by mistake.
  remote = shows;
  const l = (await c.post('lists', { name: 'Must see', mode: 'remote', kind: 'movie', url })).json;
  expect(l).toMatchObject({ items: 0, error: expect.stringMatching(/holds shows, not movies/) });
  await c.put(`lists/${l.id}/targets`, { targets: [{ instanceId: instance }] });
  const change = (kind: string, more: object = {}) => c.put(`lists/${l.id}`, { name: 'Must see', url, kind, ...more });
  // A source that is down changes nothing.
  remote = { status: 500, body: {} };
  expect((await change('show')).json.error).toMatch(/Nothing was changed/);
  expect((await c.get(`lists/${l.id}`)).json).toMatchObject({ kind: 'movie', targets: [{ instanceId: instance }] });
  remote = both;
  expect((await change('show')).json).toMatchObject({ kind: 'show', items: 1, error: null });
  const now = (await c.get(`lists/${l.id}`)).json;
  expect(now.titles.map((x: any) => x.title)).toEqual(['Breaking Bad']);
  expect(now.targets).toEqual([]);
  // Another list reads its shows, so it has to stay as it is.
  const smart = (await c.post('lists', { name: 'Built on it', mode: 'smart', kind: 'show', rules: { kind: 'show', fromLists: [l.id] } })).json;
  expect((await change('movie')).json.error).toMatch(/Built on it/);
  expect((await c.put(`lists/${smart.id}`, { name: 'Built on it', kind: 'movie', rules: { kind: 'movie', sort: 'votes', limit: 1 } })).json).toMatchObject({ kind: 'movie', items: 1, rules: { kind: 'movie' } });
  expect((await change('movie')).json).toMatchObject({ kind: 'movie', items: 1 });
  // A manual list has nowhere to read the other kind from.
  const manual = (await c.post('lists', { name: 'Mine', mode: 'static', kind: 'movie' })).json;
  await c.post(`lists/${manual.id}/items`, { titleId: id('tt1160419') });
  expect((await c.put(`lists/${manual.id}`, { name: 'Mine', kind: 'show' })).status).toBe(400);
  await c.del(`lists/${manual.id}/items/${id('tt1160419')}`);
  expect((await c.put(`lists/${manual.id}`, { name: 'Mine', kind: 'show' })).json.kind).toBe('show');
});

test('a saved list can be searched by title', async () => {
  const l = (await c.post('lists', { name: 'Searchable', mode: 'static', kind: 'movie' })).json;
  for (const x of ['tt0211915', 'tt1160419', 'tt0111161']) await c.post(`lists/${l.id}/items`, { titleId: id(x) });
  const find = async (q: string) => { const r = (await c.get(`lists/${l.id}?${new URLSearchParams({ q })}`)).json; return [r.found, r.items, r.titles.map((t: any) => t.title)]; };
  expect(await find('AMELIE')).toEqual([1, 3, ['Amélie']]);
  expect(await find('fabuleux')).toEqual([1, 3, ['Amélie']]); // its original title
  expect(await find('the shaw')).toEqual([1, 3, ['The Shawshank Redemption']]);
  expect(await find('nothing')).toEqual([0, 3, []]);
  expect((await find(''))[0]).toBeNull();
  await c.del(`lists/${l.id}`);
});
