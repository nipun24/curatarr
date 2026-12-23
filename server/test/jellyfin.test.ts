import { beforeAll, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

const at = (iso: string) => ({ LastPlayedDate: iso, Played: true });
const shows: any[] = [{ Id: 's1', Type: 'Series', Name: 'Breaking Bad', ProviderIds: { Tvdb: '81189' } }];
const movies: any[] = [{ Id: 'm1', Type: 'Movie', Name: 'Dune', ProductionYear: 2021, CriticRating: 83, ProviderIds: { Imdb: 'tt1160419', Tmdb: '438631' } }, { Id: 'm2', Type: 'Movie', Name: 'Holiday 2019', ProviderIds: {} }];
const ep = (n: number, more: object = {}) => ({ Id: `e${n}`, Type: 'Episode', Name: `E${n}`, SeriesId: 's1', SeriesName: 'Breaking Bad', ParentIndexNumber: 1, IndexNumber: n, ProviderIds: {}, ...more });
const played: Record<string, any[]> = {
  u1: [{ ...movies[0], UserData: at('2024-02-01T20:00:00.1234567Z') }, { ...ep(1), UserData: at('2024-01-01T20:00:00.0000000Z') }, { ...ep(2, { IndexNumberEnd: 3 }), UserData: at('2024-01-02T20:00:00.0000000Z') },
    { ...movies[1], UserData: at('2024-01-03T20:00:00.0000000Z') }, { ...ep(4), UserData: { Played: true } }],
  u2: [{ ...movies[0], UserData: at('2024-03-01T20:00:00.0000000Z') }],
};
let activity: any[] | undefined = [];
let onItems: (() => Promise<unknown>) | undefined;
const jf = await mock(async (r) => {
  if (r.headers.authorization !== 'MediaBrowser Token="jk"') return { status: 401, body: {} };
  const u = new URL(r.url, 'http://x'), q = u.searchParams;
  if (u.pathname === '/System/Info') return { body: { Id: 'srv', ServerName: 'Den' } };
  if (u.pathname === '/Users') return { body: [{ Id: 'u1', Name: 'Alice' }, { Id: 'u2', Name: 'kid' }] };
  if (u.pathname === '/System/ActivityLog/Entries') return activity ? { body: { Items: activity, TotalRecordCount: activity.length } } : { status: 403, body: {} };
  if (u.pathname !== '/Items') return undefined;
  const f = onItems; if (q.get('userId')) { onItems = undefined; await f?.(); }
  let rows = [...shows, ...movies];
  if (q.get('ids')) rows = rows.filter((x) => q.get('ids')!.split(',').includes(x.Id));
  else if (q.get('userId')) rows = [...played[q.get('userId')!]!].sort((a, b) => String(b.UserData.LastPlayedDate ?? '').localeCompare(String(a.UserData.LastPlayedDate ?? '')));
  const s = Number(q.get('startIndex') ?? 0);
  return { body: { TotalRecordCount: rows.length, Items: rows.slice(s, s + 2) } };
});
const t = await boot();
let c: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { c = await admin(t); await seedCatalog(t); });
const id = (imdb: string) => t.get<any>('SELECT id FROM titles WHERE imdb_id = ?', imdb).id as number;
const alice = () => t.get<any>("SELECT id FROM users WHERE username = 'alice'").id as number;
const plays = (user = alice()) => t.all<any>("SELECT t.title, e.season s, e.number n, p.watched_at at FROM plays p JOIN titles t ON t.id = p.title_id LEFT JOIN episodes e ON e.id = p.episode_id WHERE p.user_id = ? ORDER BY p.watched_at, e.number", user).map((p) => `${p.title}${p.n ? ` ${p.s}x${p.n}` : ''} ${p.at.slice(0, 10)}`);
const sync = async () => { const { enqueue } = await import('../src/jobs.ts'); const j = enqueue('jellyfin.sync'); await t.idle(); return t.job(j.id).result; };
const state = async () => (await c.get('jellyfin')).json;

test('what was watched in Jellyfin is read for the people matched to it, once', async () => {
  expect((await c.put('jellyfin', { url: jf.url, token: 'bad' })).json.error ?? '').toMatch(/rejected the API key/);
  expect((await c.put('jellyfin', { url: jf.url, token: 'jk' })).json.name).toBe('Den');
  await t.idle();
  // Matched by name. A file with two episodes counts for both, and what has no date is left out.
  expect(plays()).toEqual(['Breaking Bad 1x1 2024-01-01', 'Breaking Bad 1x2 2024-01-02', 'Breaking Bad 1x3 2024-01-02', 'Dune 2024-02-01']);
  expect(await state()).toMatchObject({ connected: true, from: null, missed: { total: 1, items: [{ title: 'Holiday 2019', accounts: 'Alice' }] }, accounts: [{ id: 'u1', userId: alice() }, { id: 'u2', userId: null }] });
  expect(JSON.stringify(await state())).not.toContain('jk"');
  expect(await sync()).toMatchObject({ added: 0 });

  played.u1![0].UserData = at('2025-06-01T20:00:00.0000000Z'); // watched again
  expect(await sync()).toMatchObject({ added: 1, unmatched: 1 }); // the one nobody recognised is tried again
  expect(plays().filter((p) => p.startsWith('Dune'))).toEqual(['Dune 2024-02-01', 'Dune 2025-06-01']);
});

test('starting something again only counts once it is finished', async () => {
  const dune = played.u1![0], ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString(), n = () => plays().filter((p) => p.startsWith('Dune')).length, was = n();
  const log = (Type: string, min: number) => ({ Type, ItemId: 'm1', UserId: 'u1', Date: ago(min) });
  dune.RunTimeTicks = 150 * 60 * 1e7;
  dune.UserData = { ...at(ago(100)), PlaybackPositionTicks: 5e9 }; // under way, or left halfway
  await sync(); expect(n()).toBe(was);
  dune.UserData = at(ago(99)); activity = [log('VideoPlayback', 100)]; // the first minutes leave no position
  await sync(); expect(n()).toBe(was);
  activity = [log('VideoPlaybackStopped', 98), log('VideoPlayback', 100)]; // and gave up there
  await sync(); await sync(); expect(n()).toBe(was);
  dune.UserData = at(ago(1)); activity = [log('VideoPlaybackStopped', 1), log('VideoPlayback', 90), ...activity];
  await sync(); expect(n()).toBe(was + 1);
  await sync(); expect(n()).toBe(was + 1);
  // A server that does not share its log: a repeat counts, as it did.
  activity = undefined;
  t.run("DELETE FROM plays WHERE watched_at > '2026-01-01'"); dune.UserData = at(ago(0.5));
  await sync(); expect(n()).toBe(was + 1);
  t.run("DELETE FROM plays WHERE watched_at > '2026-01-01'"); activity = []; dune.UserData = at('2025-06-01T20:00:00.0000000Z');
  await sync();
});

test('an old date set in Jellyfin is found by the daily full read, and only then', async () => {
  played.u1!.push({ ...ep(5), UserData: at('2020-05-05T20:00:00.0000000Z') });
  expect(await sync()).toMatchObject({ added: 0 });
  const { setRaw, getRaw } = await import('../src/settings.ts');
  setRaw('jellyfinRead', { ...getRaw<object>('jellyfinRead'), full: Date.now() - 25 * 3600_000 });
  expect(await sync()).toMatchObject({ added: 1 });
  expect(plays()[0]).toBe('Breaking Bad 1x5 2020-05-05');
});

test('viewings that were moved or deleted here are left alone', async () => {
  const dune = t.all<any>('SELECT id FROM plays WHERE title_id = ? ORDER BY watched_at', id('tt1160419'));
  await c.put(`plays/${dune[1].id}`, { watchedAt: '2022-01-01T10:00:00.000Z' });
  await c.del(`plays/${dune[0].id}`);
  const was = plays();
  await c.post('jellyfin/read', {}); await t.idle();
  expect(plays()).toEqual(was);
  // The missed one is still offered, and can be dismissed for good.
  await c.put('jellyfin/missed', { type: 'movie', title: 'Holiday 2019', dismissed: true });
  await c.post('jellyfin/read', {}); await t.idle();
  expect((await state()).missed.total).toBe(0);
});

test('somebody matched later gets their past plays, also while a read is under way', async () => {
  const kid = (await c.post('users', { username: 'dave', password: 'dave password' })).json?.id ?? t.get<any>("SELECT id FROM users WHERE username = 'dave'").id;
  onItems = () => c.put('jellyfin/accounts', { accounts: [{ id: 'u2', userId: kid }] });
  await c.post('jellyfin/read', {}); await t.idle();
  expect(onItems).toBeUndefined();
  expect(plays(kid)).toEqual(['Dune 2024-03-01']);
  expect((await c.put('jellyfin/accounts', { accounts: [{ id: 'u2', userId: 999 }] })).status).toBe(400);
});

test('titles open in Jellyfin, and its critic score fills in', async () => {
  await c.post('jobs/jellyfin.library/run'); await t.idle();
  const link = async () => (await c.get(`titles/${id('tt1160419')}`)).json.jellyfin;
  expect(await link()).toBe(`${jf.url}/web/#/details?id=m1&serverId=srv`);
  await c.put('jellyfin/links', { webUrl: 'https://watch.example.com/' });
  expect(await link()).toBe('https://watch.example.com/web/#/details?id=m1&serverId=srv');
  expect((await c.put('jellyfin/links', { webUrl: 'javascript:alert(1)' })).status).toBe(400);
  expect((await c.get(`titles/${id('tt1160419')}/details`)).json.scores.tomatoes).toBe(83);
  const eve = t.client(); await c.post('users', { username: 'eve', password: 'eve password' }); await eve.post('auth/login', { username: 'eve', password: 'eve password' });
  expect((await eve.get(`titles/${id('tt1160419')}`)).json.jellyfin).toBeNull(); // nobody in Jellyfin is Eve
  expect((await eve.get('jellyfin')).status).toBe(403);
  expect(t.get<any>('SELECT count(*) n FROM jellyfin_library').n).toBe(2);
});

test('it can start from now, survives a backup, and can be disconnected', async () => {
  const { createBackup } = await import('../src/backup.ts');
  expect(createBackup().size).toBeGreaterThan(0);
  await c.del('jellyfin');
  expect(await state()).toMatchObject({ connected: false, url: '', webUrl: '', accounts: [], missed: { total: 0 } });
  t.run("DELETE FROM plays WHERE source = 'jellyfin'"); t.run('DELETE FROM removed_plays');
  await c.put('jellyfin', { url: jf.url, token: 'jk', history: 'new' }); await t.idle();
  expect(plays()).toEqual([]);
  // Watched long before, and only looked at now: not a new viewing. Then one that is.
  played.u1![2].UserData = { ...at(new Date(Date.now() + 4000).toISOString()), PlaybackPositionTicks: 5e9, PlayCount: 2 };
  expect(await sync()).toMatchObject({ added: 0 });
  played.u1![1].UserData = at(new Date(Date.now() + 5000).toISOString());
  expect(await sync()).toMatchObject({ added: 1 });
  await c.post('jellyfin/read', { everything: true }); await t.idle();
  expect(plays().length).toBe(5);
  expect((await t.client().post('jellyfin/read', {})).status).toBe(401);
});
