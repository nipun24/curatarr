import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AppError } from './auth.ts';
import { createBackup, listBackups } from './backup.ts';
import { config, dirs } from './config.ts';
import { decrypt, encrypt, randomToken } from './crypto.ts';
import { db, dbPath, initDb, migrate } from './db.ts';
import { detailsBusy } from './details.ts';
import { resumeJobs, stopJobs } from './jobs.ts';
import { errText, log } from './log.ts';
import { lookupsBusy } from './metadata.ts';
import { reopenPictures } from './pictures.ts';

const staged = () => path.join(config.dataDir, 'restore.db');
const previous = () => `${dbPath()}.old`;
const drop = (file: string) => { for (const s of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + s, { force: true }); };

export interface Checked { id: string; users: { name: string; admin: boolean }[]; plays: number; titles: number; lists: number; lastPlay: string | null; credentialsLost: boolean }
let ready: Checked | undefined;
let checking = false;

/** Requests being answered now, and whether new ones are turned away. Kept by the hooks in app.ts. */
export const traffic = { open: 0, closed: false };

/** Finishes or takes back a restore that was cut off, such as by a power failure. Runs before the database is opened. */
export function recoverRestore() {
  if (fs.existsSync(previous())) {
    if (fs.existsSync(dbPath())) drop(previous());
    else { fs.renameSync(previous(), dbPath()); log.warn('A restore was interrupted. The earlier database is back in place.'); }
  }
  drop(staged());
}

export function cancelRestore() {
  ready = undefined;
  drop(staged());
}

/** Copies a backup aside and looks inside. Nothing that is in use changes. */
export async function checkBackup(from: { name: string } | { stream: Readable & { truncated?: boolean } }): Promise<Checked> {
  if (checking) throw new AppError(409, 'Another backup is being checked. Try again in a moment.');
  checking = true;
  try {
    cancelRestore();
    if ('name' in from) {
      if (!listBackups().some((b) => b.name === from.name)) throw new AppError(404, 'That backup does not exist');
      await fs.promises.copyFile(path.join(dirs().backups, from.name), staged());
    } else {
      await pipeline(from.stream, fs.createWriteStream(staged()));
      if (from.stream.truncated) throw new AppError(413, 'The file is larger than 4 GB');
    }
    return (ready = inspect());
  } catch (e) {
    cancelRestore();
    // A file that looks right but lacks a table or a column fails in the middle of reading it.
    throw e instanceof Database.SqliteError ? new AppError(400, 'That backup is damaged. Try an earlier one.') : e;
  } finally {
    checking = false;
  }
}

function inspect(): Checked {
  const d = new Database(staged());
  try {
    try {
      if (!d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_titles'").get()) throw new Error('no tables');
    } catch { throw new AppError(400, 'That file is not a Curatarr backup'); }
    if (d.pragma('integrity_check', { simple: true }) !== 'ok') throw new AppError(400, 'That backup is damaged. Try an earlier one.');
    try { migrate(d); } catch (e) { throw new AppError(400, errText(e)); }
    const users = d.prepare("SELECT username name, role = 'admin' admin FROM users WHERE disabled = 0 ORDER BY id").all() as { name: string; admin: number }[];
    if (!users.some((u) => u.admin)) throw new AppError(400, 'That backup has no administrator, so nobody could manage Curatarr after restoring it');

    // Written with another key, saved credentials are of no use and would only cause errors.
    const readable = (v: string) => { try { decrypt(v); return true; } catch { return false; } };
    let lost = 0;
    d.transaction(() => {
      for (const s of d.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]) {
        if (!readable(s.value)) { d.prepare('DELETE FROM settings WHERE key = ?').run(s.key); lost++; }
      }
      for (const i of d.prepare('SELECT id, api_key FROM arr_instances').all() as { id: number; api_key: string }[]) {
        if (!readable(i.api_key)) { d.prepare("UPDATE arr_instances SET api_key = ?, enabled = 0, error = 'Enter the API key again, then switch it on' WHERE id = ?").run(encrypt(''), i.id); lost++; }
      }
      // Jobs and sign-ins belong to the time the copy was made.
      d.exec('DELETE FROM jobs; DELETE FROM sessions;');
    })();
    d.pragma('journal_mode = DELETE'); // leaves everything in the one file
    const n = (sql: string) => (d.prepare(sql).get() as { n: number }).n;
    return {
      id: randomToken(9), users: users.map((u) => ({ name: u.name, admin: !!u.admin })), plays: n('SELECT count(*) n FROM plays'), titles: n('SELECT count(DISTINCT title_id) n FROM plays'),
      lists: n('SELECT count(*) n FROM lists'), lastPlay: (d.prepare('SELECT max(watched_at) at FROM plays').get() as { at: string | null }).at, credentialsLost: lost > 0,
    };
  } finally {
    d.close();
  }
}

/** Replaces the database. Work in progress finishes first, as it would otherwise write into the wrong one. */
export async function applyRestore(id: string, waitMs = 30_000): Promise<{ backup: string }> {
  if (traffic.closed) throw new AppError(409, 'A restore is already running');
  if (checking || !ready || ready.id !== id || !fs.existsSync(staged())) throw new AppError(409, 'Choose the backup again');
  traffic.closed = true;
  try {
    const until = Date.now() + waitMs;
    let quiet = await stopJobs(waitMs);
    const busy = () => traffic.open > 1 || lookupsBusy() || detailsBusy();
    while (quiet && busy()) {
      if (Date.now() > until) quiet = false; else await new Promise((r) => setTimeout(r, 50));
    }
    if (!quiet) throw new AppError(409, 'Curatarr is busy with other work. Nothing was changed. Try again in a minute.');

    // From here to the end nothing waits, so no request or job can come in between.
    const backup = createBackup().name;
    db.close();
    fs.renameSync(dbPath(), previous());
    try {
      for (const s of ['-wal', '-shm']) fs.rmSync(dbPath() + s, { force: true });
      fs.renameSync(staged(), dbPath());
      initDb();
    } catch (e) {
      try { db.close(); } catch { /* it never opened */ }
      drop(dbPath());
      fs.renameSync(previous(), dbPath());
      initDb();
      log.error('A restore failed and was taken back', { error: errText(e) });
      throw new AppError(409, `The backup could not be put in place, so nothing was changed: ${errText(e)}`);
    }
    ready = undefined;
    drop(previous());
    // Posters are filed under title numbers, which mean something else in another database.
    for (const f of fs.readdirSync(dirs().images)) if (/^\d+\.\w+$/.test(f)) fs.rmSync(path.join(dirs().images, f), { force: true });
    reopenPictures();
    log.info('A backup was restored', { earlierData: backup });
    return { backup };
  } finally {
    traffic.closed = false;
    resumeJobs();
  }
}
