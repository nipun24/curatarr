import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog, TITLES } from './helpers.ts';

let up = true;
const tmdb = await mock((r) => {
  if (!up) return { status: 503, body: {} };
  // Everything on TMDB goes with "Obscure Gem", which nothing else would bring up.
  if (r.url.includes('/recommendations')) return { body: { results: [{ id: 555, title: 'Obscure Gem', release_date: '2015-01-01' }, { id: 556, title: 'Not In The Catalogue', release_date: '2015-01-01' }] } };
  return undefined;
});
// These know nothing, but say so at once. An address that cannot be reached is tried again after a pause, for every show, and jobs would take longer than idle() waits.
const nothing = await mock(() => undefined);
const t = await boot({ TMDB_URL: tmdb.url, TVMAZE_URL: nothing.url, WIKIDATA_URL: nothing.url });
const { saveSettings } = await import('../src/settings.ts');
const S = await import('../src/suggest.ts');
let c: Awaited<ReturnType<typeof admin>>;
const film = (n: number, title: string, genres: string, more: object = {}) => ({ id: `tt95${String(n).padStart(5, '0')}`, title, year: 2010 + (n % 10), runtime: 100, genres, rating: 7.8, votes: 90000, ...more });
beforeAll(async () => {
  c = await admin(t);
  await seedCatalog(t, [...TITLES,
    ...Array.from({ length: 20 }, (_, i) => film(i, `Space ${i}`, 'Sci-Fi')), ...Array.from({ length: 40 }, (_, i) => film(100 + i, `Love ${i}`, 'Romance', { rating: 7.9 })),
    film(200, 'Obscure Gem', 'Drama', { year: 2015, votes: 900, rating: 7 }),
    ...Array.from({ length: 12 }, (_, i) => ({ ...film(300 + i, `Series ${i}`, i % 2 ? 'Sci-Fi' : 'Romance'), type: 'tvSeries' })),
  ]);
});
const id = (title: string) => t.get<any>('SELECT id FROM titles WHERE title = ?', title)!.id as number;
const ago = (days: number) => new Date(Date.now() - days * 86400_000).toISOString();
const me = () => t.get<any>("SELECT id FROM users WHERE username = 'alice'")!.id as number;
const watch = (title: string, days: number, episode: number | null = null) => t.run("INSERT INTO plays (user_id, title_id, episode_id, watched_at, source, created_at) VALUES (?, ?, ?, ?, 'manual', ?)", me(), id(title), episode, ago(days), t.now());
const show = (title: string, episodes: number, seen: number, last: number, airedAgo = 900) => {
  for (let n = 1; n <= episodes; n++) {
    const e = Number(t.run('INSERT INTO episodes (title_id, season, number, name, air_date) VALUES (?, 1, ?, ?, ?)', id(title), n, `E${n}`, ago(airedAgo).slice(0, 10)).lastInsertRowid);
    if (n <= seen) watch(title, last + (seen - n), e);
  }
};
// What the choices on Home show, and the movies somebody may have seen.
const pick = async (choice: string) => (await c.get(`suggestions?choice=${choice}`)).json;
const home = async () => {
  const h = (await c.get('home')).json;
  return { ...h, picks: h.rows.flatMap((r: any) => r.picks), start: await pick('show'), forYou: await pick('movie'), movies: h.rows.find((r: any) => r.key === 'seen')?.picks ?? [] };
};
const names = (xs: any[]) => xs.map((x) => x.title?.title ?? x.title);

test('viewings alone say how a show went', () => {
  const s = (watched: number, aired: number, days: number, more: object = {}) => S.showLiked({ watched, aired, plays: watched, first: ago(days + watched), last: ago(days), ...more });
  expect(s(10, 10, 5)).toBeGreaterThan(s(5, 10, 5));
  expect(s(10, 10, 5, { plays: 20 })).toBeGreaterThan(s(10, 10, 5));
  expect(s(2, 30, 200)).toBeLessThan(0); // tried and left
  expect(s(2, 30, 3)).toBeGreaterThan(0); // only just begun
  // Marked in one go: no sign of speed.
  expect(s(10, 20, 5, { first: ago(5) })).toBeLessThan(s(10, 20, 5));
});

test('nothing is suggested before there is something to go on', async () => {
  watch('Space 0', 3);
  await home(); await t.idle();
  expect(await home()).toMatchObject({ start: [], forYou: [], choosing: false });
});

test('somebody who never rates gets titles that fit, without a TMDB key', async () => {
  for (let i = 1; i < 8; i++) watch(`Space ${i}`, i * 3);
  await S.suggestFor(me());
  const h = await home();
  expect(names(h.forYou).slice(0, 5)).toEqual(Array(5).fill(expect.stringMatching(/^Space/)));
  expect(h.forYou[0].reason).toBe('You watch a lot of Sci-Fi');
  expect(names(h.start).filter((x: string) => Number(x.split(' ')[1]) % 2).length).toBeGreaterThanOrEqual(2); // the Sci-Fi series
  expect(names(h.forYou)).not.toContain('Space 1');
  expect(new Set(h.picks.map((x: any) => x.id)).size).toBe(h.picks.length); // no title twice
  expect(tmdb.seen.length).toBe(0);
});

test('TMDB brings in what goes with the favourites, is asked once a week, and may be down', async () => {
  saveSettings('tmdb', { apiKey: 'k' });
  t.run("UPDATE titles SET tmdb_id = id + 100000 WHERE title LIKE 'Space%'");
  t.run("UPDATE titles SET tmdb_id = 555 WHERE title = 'Obscure Gem'");
  await S.suggestFor(me());
  const asked = tmdb.seen.length, gem = (await home()).forYou.find((x: any) => x.title === 'Obscure Gem');
  expect(asked).toBe(8);
  expect(gem.reason).toMatch(/^Because you watched Space \d$/);
  expect(tmdb.seen.every((r) => !r.body && !/alice|rating/.test(r.url))).toBe(true);
  await S.suggestFor(me());
  expect(tmdb.seen.length).toBe(asked);
  t.run('UPDATE similar_titles SET fetched_at = ?', ago(30));
  up = false;
  await S.suggestFor(me());
  expect(names((await home()).forYou)).toContain('Obscure Gem');
  up = true;
});

test('a title page shows what goes with the title', async () => {
  const like = async (title: string) => names((await c.get(`titles/${id(title)}/similar`)).json);
  expect(await like('Love 5')).toEqual([]); // TMDB does not know it
  t.run("UPDATE titles SET tmdb_id = 777 WHERE title = 'Love 5'");
  up = false;
  expect(await like('Love 5')).toEqual([]);
  up = true;
  const asked = tmdb.seen.length;
  expect(await like('Love 5')).toEqual(['Obscure Gem']);
  expect(await like('Love 5')).toEqual(['Obscure Gem']);
  expect(tmdb.seen.length).toBe(asked + 1); // the answer is kept
  up = false;
  t.run('UPDATE similar_titles SET fetched_at = ?', ago(30));
  expect(await like('Love 5')).toEqual(['Obscure Gem']);
  up = true;
  await c.put(`titles/${id('Obscure Gem')}/rejected`, { rejected: true });
  expect(await like('Love 5')).toEqual([]);
  await c.put(`titles/${id('Obscure Gem')}/rejected`, { rejected: false });
});

test('watched, dropped and turned down titles go at once and stay away', async () => {
  const [a, b, d] = (await home()).forYou;
  await c.post(`titles/${a.id}/track`);
  await c.put(`titles/${b.id}/state`, { dropped: true });
  await c.put(`titles/${d.id}/rejected`, { rejected: true });
  const gone = [a.id, b.id, d.id], shown = async () => { const h = await home(); return [...h.forYou, ...h.movies, ...h.start].map((x: any) => x.id); };
  for (const x of gone) expect(await shown()).not.toContain(x);
  await S.suggestFor(me());
  for (const x of gone) expect(await shown()).not.toContain(x);
  // Undo brings it back.
  await c.put(`titles/${d.id}/rejected`, { rejected: false });
  await S.suggestFor(me());
  expect(await shown()).toContain(d.id);
  // Saving one for later keeps it in place until the next run.
  const [first] = (await home()).forYou;
  await c.put(`titles/${first.id}/state`, { watchlist: true });
  expect((await home()).forYou[0]).toMatchObject({ id: first.id, watchlist: true });
});

test('a rating counts when there is one', () => {
  const uid = me(), of = (x: string) => S.opinions(uid).find((o) => o.title.title === x)!.liked, before = of('Space 5');
  t.run('INSERT INTO user_titles (user_id, title_id, rating, rated_at) VALUES (?, ?, 10, ?)', uid, id('Space 5'), t.now());
  t.run('INSERT INTO user_titles (user_id, title_id, rating, rated_at) VALUES (?, ?, 2, ?)', uid, id('Space 6'), t.now());
  expect(of('Space 5')).toBeGreaterThan(before);
  expect(of('Space 6')).toBeLessThan(0);
});

test('shows left halfway are neither up next nor suggested', async () => {
  show('Series 0', 10, 4, 2); // watching
  show('Series 2', 10, 8, 200); // left, nearly done
  show('Series 4', 30, 4, 300); // left early
  show('Series 6', 10, 5, 200); t.run('UPDATE episodes SET air_date = ? WHERE title_id = ? AND number > 5', ago(3).slice(0, 10), id('Series 6')); // was waiting for new episodes
  show('Series 8', 10, 5, 400); await c.put(`titles/${id('Series 8')}/state`, { dropped: true });
  const h = await home();
  expect(names(h.next).sort()).toEqual(['Series 0', 'Series 6']);
  expect(names(h.picks)).not.toContain('Series 2');
  expect(names(h.picks)).not.toContain('Series 4');
});

let short: string[] = [];
test('Home has rows that say why, with every title once', async () => {
  const like = [1, 2, 3, 4, 5].map((n) => id(`Love ${n}`));
  t.run("INSERT INTO similar_titles VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET data = excluded.data", id('Space 5'), JSON.stringify(like), t.now()); // the one with a 10
  for (const x of ['Space 5', 'Love 9', 'Love 10']) t.run('INSERT INTO plex_library (title_id, rating_key) VALUES (?, ?)', id(x), x);
  t.run("INSERT INTO jellyfin_library VALUES (?, 'x')", id('Series 9'));
  await S.suggestFor(me()); // without what the tests above watched or put away
  short = names(await pick('movie')).filter((x: string) => x.startsWith('Space')).slice(0, 4).sort();
  expect(short.length).toBe(4);
  for (const x of short) t.run('UPDATE titles SET votes = 5000, runtime = 80 WHERE title = ?', x);
  await S.suggestFor(me());
  const h = await home(), row = (key: string) => h.rows.find((r: any) => r.key === key);
  expect(new Set(h.picks.map((p: any) => p.id)).size).toBe(h.picks.length);
  expect(row(`because:${id('Space 5')}`)).toMatchObject({ title: 'Because you loved Space 5' });
  expect(names(row(`because:${id('Space 5')}`).picks).sort()).toEqual([1, 2, 3, 4, 5].map((n) => `Love ${n}`));
  expect(names(row('server').picks).sort()).toEqual(['Love 10', 'Love 9', 'Series 9']); // not the one that was watched
  expect(names(row('gem').picks)).toEqual(expect.arrayContaining(short));
  expect(h.choices).toEqual(['movie', 'show', 'short', 'server']);
  expect(names(await pick('short')).sort()).toEqual(short);
  expect(names(await pick('server')).sort()).toEqual(['Love 10', 'Love 9', 'Series 9']);
  expect((await c.get('suggestions?choice=else')).status).toBe(400);
});

test('a suggestion nobody takes up rests for four weeks', async () => {
  const gem = id(short[0]!), days = () => t.get<any>('SELECT days, rest_until FROM suggestion_views WHERE title_id = ?', gem);
  const look = () => c.post('suggestions/shown', { ids: [gem, 999999, id('Space 1')] }), yesterday = () => t.run('UPDATE suggestion_views SET last_day = ?', ago(1).slice(0, 10));
  await look(); await look();
  expect(days()).toEqual({ days: 1, rest_until: null }); // days count, not looks
  expect(t.get<any>('SELECT count(*) n FROM suggestion_views').n).toBe(1); // only what was suggested
  for (let i = 0; i < 4; i++) { yesterday(); await look(); }
  expect(names((await home()).picks)).toContain(short[0]); // it does not vanish under somebody's eyes
  await S.suggestFor(me());
  const h = await home();
  expect(names([...h.picks, ...h.forYou, ...await pick('short')])).not.toContain(short[0]);
  t.run('UPDATE suggestion_views SET rest_until = ?', ago(1));
  await S.suggestFor(me());
  expect(names(await pick('short'))).toContain(short[0]);
});

test('started by hand, the job chooses again for everybody', async () => {
  await S.suggestFor(me());
  t.run("DELETE FROM suggestions WHERE shelf = 'gem'");
  const gems = async () => names((await home()).rows.find((r: any) => r.key === 'gem')?.picks ?? []).length;
  await home(); await t.idle();
  expect(await gems()).toBe(0); // chosen a moment ago, so nobody is due
  await c.post('jobs/suggestions/run'); await t.idle();
  expect(await gems()).toBeGreaterThan(0);
});

test('each person can turn suggestions off, and start over', async () => {
  await c.put(`titles/${id('Love 1')}/rejected`, { rejected: true });
  expect((await c.get('me')).json).toMatchObject({ suggestions: true, rejected: 1 });
  await c.call('DELETE', 'me/rejected');
  expect((await c.get('me')).json.rejected).toBe(0);
  await c.call('PATCH', 'me', { suggestions: false });
  await home(); await t.idle();
  expect(await home()).toMatchObject({ start: [], forYou: [], choosing: false });
  await S.suggestFor(me()); // a run that was already going must not bring them back
  expect((await home()).forYou).toEqual([]);
  await c.call('PATCH', 'me', { suggestions: true });
  expect((await home()).choosing).toBe(true);
  await t.idle();
  expect((await home()).forYou.length).toBeGreaterThan(0);
});

test('what was turned down is in backups', async () => {
  await c.put(`titles/${id('Love 2')}/rejected`, { rejected: true });
  const { createBackup } = await import('../src/backup.ts');
  const { dirs } = await import('../src/config.ts');
  const D = (await import('better-sqlite3')).default, b = new D(`${dirs().backups}/${createBackup().name}`, { readonly: true });
  expect(b.prepare('SELECT t.title FROM rejected_titles r JOIN titles t ON t.id = r.title_id').all()).toEqual([{ title: 'Love 2' }]);
  b.close();
});
