import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { admin, boot, mock, seedCatalog } from './helpers.ts';

const KB = 1e-6, DAY = 86400_000;
const web = await mock((r) => (r.url.startsWith('/ok') ? { body: Buffer.alloc(1000, 'n'), headers: { 'content-type': r.url.endsWith('webp') ? 'image/webp' : 'image/jpeg' } } : undefined));
const t = await boot();
const P = await import('../src/pictures.ts');
const { saveSettings } = await import('../src/settings.ts');
const at = (f: string) => path.join(t.dir, 'images', f);
/** A copy of 1 kB, fetched and last seen so many days ago. */
const put = (f: string, got: number, seen = got) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), Buffer.alloc(1000, 'o')); fs.utimesSync(at(f), new Date(Date.now() - seen * DAY), new Date(Date.now() - got * DAY)); };
/** Judged by its date and never opened: on Linux, reading a file counts as having seen it. */
const is = (f: string) => { const s = fs.statSync(at(f), { throwIfNoEntry: false }); return !s ? 'gone' : Date.now() - s.mtimeMs < DAY ? 'new' : 'old'; };
const limit = (limitGb: number | null) => { saveSettings('pictures', { limitGb }); P.reopenPictures(); };
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); expect(ok()).toBe(true); };
beforeEach(() => { fs.rmSync(path.join(t.dir, 'images'), { recursive: true, force: true }); fs.mkdirSync(path.join(t.dir, 'images')); limit(1); });

test('the pictures unseen for longest make room for new ones', async () => {
  put('1.jpg', 3); put('2.jpg', 9, 1); put('cast/a.jpg', 5); put('backdrop/b.jpg', 4);
  limit(4 * KB);
  P.findPicture('cast/a'); // somebody looks at the one that was next to go
  await P.savePicture('5', `${web.url}/ok`);
  expect(['1.jpg', '2.jpg', 'cast/a.jpg', 'backdrop/b.jpg', '5.jpg'].map(is)).toEqual(['old', 'old', 'old', 'gone', 'new']);
  P.reopenPictures(); // a restart remembers what was seen
  await P.savePicture('6', `${web.url}/ok`);
  expect(['1.jpg', '2.jpg', 'cast/a.jpg', '5.jpg'].map(is)).toEqual(['gone', 'old', 'old', 'new']);
  expect(P.pictureUse()).toEqual({ bytes: 4000, count: 4 });
});

test('a smaller limit makes room at once, and Never keeps everything', async () => {
  for (let i = 1; i <= 6; i++) put(`${i}.jpg`, i);
  limit(null);
  expect(P.pictureUse().count).toBe(6);
  expect(P.roomAhead()).toBe(true);
  limit(2 * KB);
  expect([1, 2, 3, 6].map((i) => is(`${i}.jpg`))).toEqual(['old', 'old', 'gone', 'gone']);
  expect(P.roomAhead()).toBe(false); // nothing is fetched ahead at the cost of these
});

test('after 150 days a picture is replaced when it is seen, and deleted if it is not', async () => {
  put('1.jpg', 151, 20); put('2.jpg', 151, 20); put('3.jpg', 151, 20); put('4.jpg', 151); put('5.jpg', 181, 1); put('6.jpg', 149); put('7.jpg', 151, 20); put('8.jpg.part', 2);
  P.reopenPictures();
  expect(P.findPicture('1', `${web.url}/ok`)).toBe(at('1.jpg')); // the old one, without waiting
  P.findPicture('2', `${web.url}/ok.webp`); P.findPicture('3', `${web.url}/missing`); P.findPicture('6', `${web.url}/ok`);
  await until(() => is('1.jpg') === 'new' && is('2.webp') === 'new' && web.seen.some((r) => r.url === '/missing'));
  expect([is('2.jpg'), is('3.jpg'), is('6.jpg')]).toEqual(['gone', 'old', 'old']);
  const asked = web.seen.length;
  P.findPicture('3', `${web.url}/missing`);
  expect(web.seen.length).toBe(asked); // once a day is enough for one that is not there
  expect(P.tidyPictures()).toMatchObject({ deleted: 2, count: 5 });
  expect(['3.jpg', '4.jpg', '5.jpg', '6.jpg', '7.jpg', '8.jpg.part'].map(is)).toEqual(['old', 'gone', 'gone', 'old', 'old', 'gone']);
});

test('an old picture stays when its source is down, and that source is left alone for a while', async () => {
  put('1.jpg', 160, 20); put('2.jpg', 160, 20);
  P.reopenPictures();
  P.findPicture('1', 'http://127.0.0.1:9/x');
  await new Promise((r) => setTimeout(r, 900));
  const asked = web.seen.length;
  expect(P.findPicture('2', `${web.url}/ok`)).toBe(at('2.jpg'));
  await new Promise((r) => setTimeout(r, 50));
  expect(web.seen.length).toBe(asked);
  expect([is('1.jpg'), is('2.jpg')]).toEqual(['old', 'old']);
});

test('an emptied folder fills again, and the size is an administrator’s to choose', async () => {
  const c = await admin(t);
  await seedCatalog(t);
  const id = t.get<any>("SELECT id FROM titles WHERE kind = 'movie'").id;
  t.run('UPDATE titles SET poster_url = ? WHERE id = ?', `${web.url}/ok`, id);
  for (let i = 0; i < 2; i++) { expect((await c.get(`titles/${id}/poster`)).status).toBe(200); expect(is(`${id}.jpg`)).toBe('new'); fs.rmSync(at(`${id}.jpg`)); }
  expect((await c.get('settings')).json.pictures).toEqual({ limitGb: 1 });
  expect((await c.put('settings/pictures', { limitGb: 0.1 })).status).toBe(400);
  for (const limitGb of [2.5, null]) { expect((await c.put('settings/pictures', { limitGb })).status).toBe(200); expect((await c.get('settings')).json.pictures).toEqual({ limitGb }); }
  expect((await t.client().put('settings/pictures', { limitGb: 1 })).status).toBe(401);
});
