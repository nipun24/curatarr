import { beforeAll, expect, test } from 'vitest';
import { airsAt } from '../src/airtime.ts';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), flat = (s: string) => s.replace(/[-:]|\.\d+/g, '');
let show: object = { airsTime: '21:00', originalCountry: 'usa' };
const tvdb = await mock((r) => {
  if (r.url === '/login') return { body: { data: { token: 'x' } } };
  if (r.url.startsWith('/series/81189/extended')) return { body: { data: { id: 81189, status: { name: 'Continuing' }, ...show } } };
  const e = (number: number, aired: string) => ({ id: number, seasonNumber: 9, number, name: `E${number}`, aired, runtime: 60 });
  if (r.url.startsWith('/series/81189/episodes')) return { body: { data: { episodes: [e(1, day(3)), e(2, day(10)), e(3, day(17))] }, links: { next: null } } };
  return undefined;
});
const tvmaze = await mock((r) => {
  const e = (number: number, airdate: string, airtime: string, airstamp: string) => ({ season: 9, number, airdate, airtime, airstamp });
  if (r.url.startsWith('/lookup/shows')) return { body: { id: 169 } };
  if (r.url.startsWith('/shows/169')) return { body: { id: 169, status: 'Running', _embedded: { episodes: [
    e(1, day(3), '20:00', `${day(4)}T01:00:00+00:00`), e(2, day(10), '', `${day(10)}T12:00:00+00:00`), e(3, day(24), '20:00', `${day(25)}T01:00:00+00:00`)] } } };
  return undefined;
});
const t = await boot({ TVDB_URL: tvdb.url, TVMAZE_URL: tvmaze.url });
let c: Awaited<ReturnType<typeof admin>>, id = 0;
beforeAll(async () => {
  c = await admin(t); await seedCatalog(t);
  id = t.get<any>("SELECT id FROM titles WHERE imdb_id = 'tt0903747'").id;
  await c.put('settings/tvdb', { apiKey: 'k' });
  await t.idle();
  t.run('UPDATE titles SET tvdb_id = 81189 WHERE id = ?', id);
  t.run('INSERT INTO user_titles (user_id, title_id, watchlisted_at) SELECT id, ?, ? FROM users', id, t.now());
});
const refresh = async () => {
  t.run('DELETE FROM episodes WHERE title_id = ?', id);
  const { refreshShow } = await import('../src/metadata.ts');
  const source = await refreshShow(t.get<any>('SELECT * FROM titles WHERE id = ?', id));
  return { source, dates: t.all<any>('SELECT air_date FROM episodes WHERE title_id = ? ORDER BY number', id).map((e) => e.air_date) };
};

test('a day and a time in the country of a show make a moment', () => {
  expect(airsAt('2027-01-05', '21:00', 'usa')).toBe('2027-01-06T02:00:00.000Z');
  expect(airsAt('2027-07-06', '21:00', 'usa')).toBe('2027-07-07T01:00:00.000Z'); // summer time
  expect(airsAt('2027-03-14', '01:30', 'usa')).toBe('2027-03-14T06:30:00.000Z'); // just before the clocks change
  expect(airsAt('2027-03-14', '03:30', 'usa')).toBe('2027-03-14T07:30:00.000Z'); // and just after
  expect(airsAt('2027-01-05', '9:00', 'jpn')).toBe('2027-01-05T00:00:00.000Z');
  for (const [time, country] of [['', 'usa'], [null, 'usa'], ['25:00', 'usa'], ['21:00', 'xyz'], ['21:00', null]] as const) expect(airsAt('2027-01-05', time, country)).toBe('2027-01-05');
  expect(airsAt('soon', '21:00', 'usa')).toBe('soon');
});

test('upcoming episodes get the air time from TVDB, also in the calendar link', async () => {
  const { source, dates } = await refresh();
  expect(source).toBe('TVDB');
  expect(dates).toEqual([3, 10, 17].map((n) => airsAt(day(n), '21:00', 'usa')));
  expect(tvmaze.seen).toHaveLength(0); // nobody else has to be asked
  expect((await c.get('calendar')).json.map((e: any) => e.airDate)).toEqual(dates);
  const { token } = (await c.post('calendar/link')).json, ics = (await t.client().get(`/feeds/${token}/calendar.ics`)).text;
  expect(ics).toContain(`DTSTART:${flat(dates[0])}\r\nDTEND:${flat(new Date(Date.parse(dates[0]) + 3600_000).toISOString())}`);
  expect(ics).not.toContain('VALUE=DATE:');
});

test('TVmaze gives the time when TVDB does not, if both mean the same episode', async () => {
  show = {};
  expect(await refresh()).toEqual({ source: 'TVDB', dates: [`${day(4)}T01:00:00.000Z`, day(10), day(17)] }); // it knows no time for the second, and has another day for the third
});
