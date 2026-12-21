import Database from 'better-sqlite3';
import fs from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import { admin, boot, seedCatalog } from './helpers.ts';

const t = await boot();
const { createBackup } = await import('../src/backup.ts');
const { recoverRestore, traffic } = await import('../src/restore.ts');
const { getSettings, saveSettings } = await import('../src/settings.ts');
let c: Awaited<ReturnType<typeof admin>>;
const film = (imdb: string) => t.get<{ id: number }>('SELECT id FROM titles WHERE imdb_id = ?', imdb)!.id;
const plays = () => t.get<{ n: number }>('SELECT count(*) n FROM plays')!.n;
const file = (name: string) => `${t.dir}/${name}`;
const upload = (data: Buffer) => {
  const b = 'x-boundary';
  return c.call('POST', 'restore/check', Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="b.db"\r\nContent-Type: application/octet-stream\r\n\r\n`), data, Buffer.from(`\r\n--${b}--\r\n`)]), { 'content-type': `multipart/form-data; boundary=${b}` });
};
/** A copy of a backup, changed by hand. */
const altered = (name: string, change: (d: Database.Database) => void) => {
  fs.copyFileSync(file(`backups/${name}`), file('altered.db'));
  const d = new Database(file('altered.db'));
  change(d); d.close();
  return fs.readFileSync(file('altered.db'));
};
const signIn = async () => { c = t.client(); expect((await c.post('auth/login', { username: 'alice', password: 'correct horse' })).status).toBe(200); };
let good = '';

beforeAll(async () => {
  c = await admin(t);
  await seedCatalog(t);
  await c.post(`titles/${film('tt0111161')}/plays`, {});
  await c.put('settings/backups', { keep: 9 });
  saveSettings('tmdb', { apiKey: 'saved-key' });
  await t.idle();
  good = createBackup().name;
});

test('a backup is described first, and nothing changes until it is applied', async () => {
  await c.post(`titles/${film('tt1160419')}/plays`, {});
  const r = await c.post('restore/check', { name: good });
  expect(r.json).toMatchObject({ users: [{ name: 'alice', admin: true }], plays: 1, titles: 1, credentialsLost: false });
  expect(plays()).toBe(2);
  expect((await c.post('restore/apply', { id: 'other' })).status).toBe(409);
  await c.del('restore');
  expect(fs.existsSync(file('restore.db'))).toBe(false);
  expect((await c.post('restore/apply', { id: r.json.id })).status).toBe(409);
  expect(plays()).toBe(2);
});

test('restoring replaces the data, keeps a copy of what was there, and signs everyone out', async () => {
  fs.writeFileSync(file('images/12.jpg'), 'x');
  const { id } = (await c.post('restore/check', { name: good })).json;
  const r = await c.post('restore/apply', { id });
  expect(r.status).toBe(200);
  expect(plays()).toBe(1);
  expect(getSettings('tmdb').apiKey).toBe('saved-key');
  expect((await c.get('home')).status).toBe(401);
  expect(fs.readdirSync(file('images'))).toEqual([]);
  expect(fs.readdirSync(t.dir).filter((f) => /old|restore/.test(f))).toEqual([]);
  await signIn();
  // The copy made on the way brings the replaced data back.
  const back = (await c.post('restore/check', { name: r.json.backup })).json;
  expect(back.plays).toBe(2);
  expect((await c.post('restore/apply', { id: back.id })).status).toBe(200);
  expect(plays()).toBe(2);
  await signIn();
  expect(traffic).toEqual({ open: 0, closed: false });
});

test('files that cannot be restored are refused with a reason', async () => {
  const no = async (data: Buffer, why: RegExp) => {
    const r = await upload(data);
    expect(r.status).toBe(400); expect(r.json.error).toMatch(why);
    expect(fs.existsSync(file('restore.db'))).toBe(false);
  };
  await no(Buffer.from('hello'), /not a Curatarr backup/);
  await no(altered(good, (d) => d.exec('DROP TABLE plays')), /damaged/);
  await no(altered(good, (d) => d.pragma('user_version = 999')), /newer version/);
  await no(altered(good, (d) => d.exec("UPDATE users SET role = 'user'")), /no administrator/);
  expect((await c.post('restore/check', { name: '../curatarr.db' })).status).toBe(404);
  const other = t.client();
  expect((await other.post('restore/check', { name: good })).status).toBe(401);
  expect(plays()).toBe(2);
});

test('credentials saved with another key are dropped, and the rest is kept', async () => {
  const data = altered(good, (d) => {
    d.exec("UPDATE settings SET value = 'AAAA' WHERE key = 'tmdb'");
    d.exec("INSERT INTO arr_instances (id, type, name, url, api_key) VALUES (1, 'radarr', 'R', 'http://x', 'AAAA')");
  });
  const r = await upload(data);
  expect(r.json).toMatchObject({ plays: 1, credentialsLost: true });
  expect((await c.post('restore/apply', { id: r.json.id })).status).toBe(200);
  expect(getSettings('tmdb').apiKey).toBeFalsy();
  expect(getSettings('backups').keep).toBe(9);
  expect(t.get('SELECT enabled FROM arr_instances')).toEqual({ enabled: 0 });
  await signIn();
});

test('a restore that fails halfway is taken back', async () => {
  await c.post(`titles/${film('tt0111161')}/plays`, {});
  const { id } = (await c.post('restore/check', { name: good })).json;
  fs.writeFileSync(file('restore.db'), 'broken since it was checked');
  const r = await c.post('restore/apply', { id });
  expect(r.status).toBe(409); expect(r.json.error).toMatch(/nothing was changed/);
  expect(plays()).toBe(2);
  expect((await c.get('home')).status).toBe(200);
});

test('a restore cut off by a power failure is taken back at the next start', async () => {
  const { db } = await import('../src/db.ts'); // the one opened by the last restore
  const dbm = file('curatarr.db');
  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(dbm, file('keep.db'));
  fs.renameSync(dbm, `${dbm}.old`);
  fs.writeFileSync(file('restore.db'), 'half');
  recoverRestore();
  expect(fs.readFileSync(dbm).equals(fs.readFileSync(file('keep.db')))).toBe(true);
  expect(fs.existsSync(`${dbm}.old`) || fs.existsSync(file('restore.db'))).toBe(false);
});
