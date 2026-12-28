import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog, TITLES } from './helpers.ts';

let answer: 'yes' | 'slow' | 'no' = 'yes';
const tmdb = await mock(async (r) => {
  const u = new URL(r.url, 'http://x');
  if (u.pathname !== '/search/multi') return undefined;
  if (answer === 'slow') await new Promise((ok) => setTimeout(ok, 1500));
  if (answer === 'no') return { status: 404, body: {} };
  return { body: { results: [
    { media_type: 'movie', id: 1003596, title: 'Avengers: Doomsday', release_date: `${YEAR}-12-18`, popularity: 400, vote_count: 3 },
    { media_type: 'person', id: 5, name: 'Doomsday' },
    { media_type: 'movie', id: 7000, title: 'Doomsday Diaries', release_date: '2011-01-01', popularity: 1, vote_count: 40 },
    { media_type: 'movie', id: 7001, title: 'Doomsday Nobody', release_date: '2012-01-01', popularity: 1, vote_count: 0 },
  ] } };
});
const YEAR = new Date().getUTCFullYear();
const t = await boot({ TMDB_URL: tmdb.url });
const { saveSettings } = await import('../src/settings.ts');
const { search } = await import('../src/search.ts');
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => {
  c = await admin(t);
  await seedCatalog(t, [...TITLES,
    { id: 'tt0483607', title: 'Doomsday', year: 2008, runtime: 113, genres: 'Action', rating: 5.9, votes: 83000 },
    { id: 'tt9100001', title: 'Doomsday', year: 2017, rating: 5.9, votes: 56 },
    { id: 'tt9100002', title: 'Doomsday Book', year: 2012, rating: 5.8, votes: 3700 },
    { id: 'tt21357150', title: 'Avengers: Doomsday', year: YEAR, genres: 'Action' },
    { id: 'tt4154796', title: 'Avengers: Endgame', year: 2019, rating: 8.4, votes: 1300000 },
    { id: 'tt10872600', title: 'Spider-Man: No Way Home', year: 2021, rating: 8.2, votes: 1000000 },
    { id: 'tt11286314', title: "Don't Look Up", year: 2021, rating: 7.2, votes: 600000 },
  ]);
});
const names = (q: string) => search(q, undefined, 8).map((x) => `${x.title} ${x.year}`);
const id = (imdb: string) => t.get<{ id: number }>('SELECT id FROM titles WHERE imdb_id = ?', imdb)!.id;

test('a known title beats an unknown one with the exact name', () => {
  expect(names('doomsday').slice(0, 3)).toEqual(['Doomsday 2008', 'Doomsday Book 2012', 'Doomsday 2017']);
});

test('names may be typed loosely', () => {
  expect(names('spiderman')[0]).toBe('Spider-Man: No Way Home 2021');
  expect(names('dont look')[0]).toBe("Don't Look Up 2021");
  expect(names('avengrs endgame')[0]).toBe('Avengers: Endgame 2019');
  expect(names('braeking bad')[0]).toBe('Breaking Bad 2008');
  expect(names('endgame movie')[0]).toBe('Avengers: Endgame 2019');
  expect(names('dune 1984')[0]).toBe('Dune 1984');
  expect(names('zzzz')).toEqual([]);
});

test('new releases come first when TMDB says they are popular, and nothing breaks without it', async () => {
  const find = async (q: string) => (await c.get(`track?q=${q}`)).json.map((x: any) => x.title);
  saveSettings('tmdb', { apiKey: 'k' });
  const found = await find('doomsday');
  expect(found[0]).toBe('Avengers: Doomsday');
  expect(found).toContain('Doomsday Diaries'); // not in the catalogue, but known well enough to track
  expect(found).not.toContain('Doomsday Nobody');
  await find('Doomsday');
  expect(tmdb.seen.length).toBe(1); // the answer is remembered
  answer = 'slow';
  const from = Date.now();
  expect((await find('dooms'))[0]).toBe('Doomsday');
  expect(Date.now() - from).toBeLessThan(1300);
  answer = 'no';
  expect((await find('doomsda'))[0]).toBe('Doomsday');
});

test('a movie takes one request, and its time can be changed or taken back', async () => {
  const dune = id('tt1160419');
  const seen = async () => (await c.get('home')).json.rows.find((r: any) => r.key === 'seen')?.picks ?? [];
  // Planning to watch a movie does not stop it being asked about: it may have been seen meanwhile.
  const recent = (await seen())[0];
  await c.put(`titles/${recent.id}/state`, { watchlist: true });
  expect((await seen()).map((x: any) => x.id)).toContain(recent.id);
  await c.put(`titles/${recent.id}/state`, { watchlist: false });
  const r = (await c.post(`titles/${dune}/track`)).json;
  expect(r).toMatchObject({ playId: expect.any(Number), episode: null });
  expect((await seen()).map((x: any) => x.id)).not.toContain(dune);
  // Turned down, it leaves the grid.
  const her = (await seen())[0];
  await c.put(`titles/${her.id}/rejected`, { rejected: true });
  expect((await seen()).map((x: any) => x.id)).not.toContain(her.id);
  await c.put(`titles/${her.id}/rejected`, { rejected: false });
  expect((await c.call('PATCH', `plays/${r.playId}`, { watchedAt: '2024-05-01T20:00:00Z' })).status).toBe(200);
  expect((await c.get(`titles/${dune}`)).json.state.lastWatched).toBe('2024-05-01T20:00:00.000Z');
  expect((await c.call('PATCH', `plays/${r.playId}`, { watchedAt: '2199-05-01T20:00:00Z' })).status).toBe(400);
  await c.post('users', { username: 'bob', password: 'another horse', role: 'user' });
  const bob = t.client();
  await bob.post('auth/login', { username: 'bob', password: 'another horse' });
  expect((await bob.call('PATCH', `plays/${r.playId}`, { watchedAt: '2024-05-01T20:00:00Z' })).status).toBe(404);
  expect((await c.del(`plays/${r.playId}`)).status).toBe(200);
  expect((await c.get(`titles/${dune}`)).json.state.plays).toBe(0);
});

test('a show moves on one episode at a time, also when it was never opened', async () => {
  const show = id('tt0903747');
  expect(t.get('SELECT count(*) n FROM episodes WHERE title_id = ?', show)).toEqual({ n: 0 });
  const first = (await c.get('track?q=breaking')).json[0];
  expect(first).toMatchObject({ title: 'Breaking Bad', next: null, known: false });
  const a = (await c.post(`titles/${show}/track`)).json;
  expect(a).toMatchObject({ episode: { season: 1, number: 1 }, next: { season: 1, number: 2 }, known: true });
  for (let i = 0; i < 5; i++) await c.post(`titles/${show}/track`);
  const done = await c.post(`titles/${show}/track`);
  expect(done.status).toBe(409); expect(done.json.error).toMatch(/no aired episode/);
  await c.del(`plays/${a.playId}`);
  expect((await c.get('track')).json[0]).toMatchObject({ id: show, next: { season: 1, number: 1 } });
  expect((await c.get(`titles/${show}`)).json.next).toMatchObject({ season: 1, number: 1 });
});

test('viewings removed from the history can be put back as they were', async () => {
  const dune = id('tt1160419'), show = id('tt0903747'), plays = () => t.all<any>('SELECT user_id, title_id, episode_id, watched_at, source, created_at, import_id FROM plays ORDER BY watched_at, title_id, episode_id');
  const { addPlay } = await import('../src/tracking.ts');
  const ep = t.get<any>('SELECT id FROM episodes WHERE title_id = ? LIMIT 1', show).id;
  const me = t.get<any>("SELECT id FROM users ORDER BY id").id;
  addPlay({ userId: me, titleId: dune, at: '2023-03-01T20:00:00Z', source: 'plex' });
  addPlay({ userId: me, titleId: show, episodeId: ep, at: '2023-03-02T20:00:00Z', source: 'manual' });
  const ids = t.all<any>("SELECT id FROM plays WHERE watched_at LIKE '2023-03-0%'").map((x) => x.id), before = plays();
  expect((await c.post('plays/remove', { ids })).json).toEqual({ removed: 2 });
  expect(plays()).toHaveLength(before.length - 2);
  // Nobody else can bring them back into being.
  const eve = t.client();
  await c.post('users', { username: 'eve', password: 'another horse', role: 'user' });
  await eve.post('auth/login', { username: 'eve', password: 'another horse' });
  expect((await eve.post('plays/restore', { ids })).json).toEqual({ restored: 0 });
  expect((await c.post('plays/restore', { ids })).json).toEqual({ restored: 2 });
  expect(plays()).toEqual(before); // dates and sources too
  expect((await c.post('plays/restore', { ids })).json).toEqual({ restored: 0 }); // once is enough
  expect(t.all("SELECT 1 FROM removed_plays WHERE watched_at LIKE '2023-03-0%'")).toEqual([]);
});

test('a calendar app reads upcoming episodes from a private link', async () => {
  const show = id('tt0903747'), day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), flat = (d: string) => d.replaceAll('-', '');
  const add = (season: number, number: number, at: string) => t.run('INSERT INTO episodes (title_id, season, number, air_date, runtime) VALUES (?, ?, ?, ?, 45)', show, season, number, at);
  add(90, 1, `${day(3)}T20:00:00.000Z`);
  add(90, 2, day(4));
  add(90, 3, `${day(5)}T12:00:00.000Z`); // what TVmaze says when it does not know the time
  add(91, 1, day(34)); add(91, 2, day(34)); add(91, 3, day(34));
  add(92, 1, day(60));
  t.run('UPDATE titles SET title = ? WHERE id = ?', 'Breaking, Bad; and a name so long that it has to go on in the next line é é é é é é é', show);
  const { token } = (await c.post('calendar/link')).json, anon = t.client(), read = (x: string) => anon.get(`/feeds/${x}/calendar.ics`);
  expect((await c.post('calendar/link')).json.token).toBe(token);
  const r = await read(token);
  expect(r.headers['content-type']).toBe('text/calendar; charset=utf-8');
  expect(r.text.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
  const text = r.text.replaceAll('\r\n ', '');
  expect(text).toContain(`DTSTART:${flat(day(3))}T200000Z\r\nDTEND:${flat(day(3))}T204500Z`);
  expect(text).toContain(`DTSTART;VALUE=DATE:${flat(day(4))}\r\nDTEND;VALUE=DATE:${flat(day(5))}`);
  expect(text).toContain(`DTSTART;VALUE=DATE:${flat(day(5))}`);
  expect(text).toContain('SUMMARY:Breaking\\, Bad\\; and a name so long that it has to go on in the next line é é é é é é é S91E01 and 2 more');
  expect(text).not.toContain('S91E02');
  expect(text).not.toContain('S92E01');
  // Only the newest link works, and only while the account does.
  const next = (await c.post('calendar/link', { replace: true })).json.token;
  expect((await read(token)).status).toBe(404);
  expect((await read(next)).status).toBe(200);
  t.run('UPDATE users SET disabled = 1 WHERE calendar_token = ?', next);
  expect((await read(next)).status).toBe(404);
  t.run('UPDATE users SET disabled = 0 WHERE calendar_token = ?', next);
  expect((await anon.post('calendar/link')).status).toBe(401);
  expect((await c.get('auth/me')).text).not.toContain(next);
});
