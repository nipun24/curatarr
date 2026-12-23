import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config, dirs } from './config.ts';
import { all, db, migrate, now } from './db.ts';
import { getSettings } from './settings.ts';
import { TRACKED } from './titles.ts';

const TABLES = ['users', 'identities', 'settings', 'episodes', 'lists', 'list_items', 'imports', 'plays', 'removed_plays', 'import_changes', 'user_titles', 'rejected_titles', 'arr_instances', 'arr_library', 'arr_pushes', 'list_targets', 'plex_accounts', 'plex_missed', 'jellyfin_accounts', 'jellyfin_seen', 'jellyfin_missed', 'charts'];

/** Writes a compact database: all user data plus the titles it refers to. The rest of the catalogue is rebuilt from its sources. */
export function createBackup() {
  const name = `curatarr-${now().replace(/[:.]/g, '-')}.db`;
  const file = path.join(dirs().backups, name);
  const part = `${file}.part`;
  fs.rmSync(part, { force: true });
  const target = new Database(part);
  migrate(target);
  target.close();
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('ATTACH ? AS bak').run(part);
  try {
    db.transaction(() => {
      db.exec(`INSERT INTO bak.titles SELECT t.* FROM main.titles t WHERE ${TRACKED.replace(/FROM (\w+) x/g, 'FROM main.$1 x')}`);
      for (const t of TABLES) db.exec(`INSERT INTO bak.${t} SELECT * FROM main.${t}${t === 'episodes' ? ' WHERE title_id IN (SELECT id FROM bak.titles)' : ''}`);
    })();
    const bad = db.pragma('bak.integrity_check', { simple: true });
    if (bad !== 'ok') throw new Error(`The backup failed its integrity check: ${bad}`);
  } finally {
    db.exec('DETACH bak');
    db.exec('PRAGMA foreign_keys = ON');
  }
  fs.renameSync(part, file);
  for (const s of ['-wal', '-shm']) fs.rmSync(part + s, { force: true });
  const keep = Math.max(1, getSettings('backups').keep);
  for (const old of listBackups().slice(keep)) fs.rmSync(path.join(dirs().backups, old.name));
  return { name, size: fs.statSync(file).size };
}

export const listBackups = () => fs.readdirSync(dirs().backups).filter((f) => /^curatarr-[\w-]+\.db$/.test(f)).sort().reverse()
  .map((name) => { const s = fs.statSync(path.join(dirs().backups, name)); return { name, size: s.size, createdAt: s.mtime.toISOString() }; });

/** Everything belonging to one person, in an open format this app can also import. */
export function exportUser(userId: number) {
  const ids = 't.kind, t.title, t.year, t.imdb_id imdb, t.tmdb_id tmdb, t.tvdb_id tvdb';
  type Row = { kind: 'movie' | 'show'; title: string; year: number | null; imdb: string | null; tmdb: number | null; tvdb: number | null };
  const base = (r: Row) => ({ kind: r.kind, title: r.title, year: r.year ?? undefined, ids: { imdb: r.imdb ?? undefined, tmdb: r.tmdb ?? undefined, tvdb: r.tvdb ?? undefined } });
  const plays = all<Row & { season: number | null; number: number | null; watched_at: string }>(
    `SELECT ${ids}, e.season, e.number, p.watched_at FROM plays p JOIN titles t ON t.id = p.title_id LEFT JOIN episodes e ON e.id = p.episode_id WHERE p.user_id = ? ORDER BY p.watched_at`, userId);
  const states = all<Row & { watchlisted_at: string | null; followed_at: string | null; dropped_at: string | null; rating: number | null; rated_at: string | null }>(
    `SELECT ${ids}, u.* FROM user_titles u JOIN titles t ON t.id = u.title_id WHERE u.user_id = ?`, userId);
  const lists = all<Row & { name: string }>(`SELECT ${ids}, l.name FROM list_items li JOIN lists l ON l.id = li.list_id JOIN titles t ON t.id = li.title_id WHERE l.user_id = ? AND l.mode = 'static' ORDER BY l.id, li.position`, userId);
  return {
    format: 'curatarr', version: 1, app: config.version, exportedAt: now(),
    items: [
      ...plays.map((r) => ({ ...base(r), season: r.season ?? undefined, episode: r.number ?? undefined, watched: true, watchedAt: r.watched_at })),
      ...states.map((r) => ({ ...base(r), watchlistedAt: r.watchlisted_at ?? undefined, followedAt: r.followed_at ?? undefined, droppedAt: r.dropped_at ?? undefined, rating: r.rating ?? undefined, ratedAt: r.rated_at ?? undefined })),
      ...lists.map((r) => ({ ...base(r), list: r.name.replace(/ \(shows\)$/, '') })),
    ],
    rules: all<{ name: string; kind: string; mode: string; rules: string | null; url: string | null }>("SELECT name, kind, mode, rules, url FROM lists WHERE user_id = ? AND mode <> 'static'", userId).map((l) => ({ ...l, rules: l.rules && JSON.parse(l.rules) })),
  };
}
