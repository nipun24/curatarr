import Database from 'better-sqlite3';
import path from 'node:path';
import { config } from './config.ts';

export type Db = Database.Database;
export let db: Db;

/** Append only. Never edit a migration that has shipped. */
const migrations: string[] = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL,
    email TEXT, password_hash TEXT, role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    disabled INTEGER NOT NULL DEFAULT 0, api_key_hash TEXT UNIQUE, created_at TEXT NOT NULL
  );
  CREATE TABLE identities (
    issuer TEXT NOT NULL, subject TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    created_at TEXT NOT NULL, PRIMARY KEY (issuer, subject)
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL, user_agent TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE titles (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('movie','show')), type TEXT NOT NULL,
    imdb_id TEXT UNIQUE, tmdb_id INTEGER, tvdb_id INTEGER, tvmaze_id INTEGER,
    title TEXT NOT NULL, original_title TEXT, norm TEXT NOT NULL, norm_original TEXT,
    year INTEGER, end_year INTEGER, runtime INTEGER, genres TEXT NOT NULL DEFAULT '',
    languages TEXT NOT NULL DEFAULT '', countries TEXT NOT NULL DEFAULT '',
    rating REAL, votes INTEGER NOT NULL DEFAULT 0, weighted REAL NOT NULL DEFAULT 0, trend REAL NOT NULL DEFAULT 0,
    status TEXT, overview TEXT, poster_url TEXT, poster_checked_at TEXT,
    meta_source TEXT, meta_refreshed_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX titles_tmdb ON titles(tmdb_id, kind) WHERE tmdb_id IS NOT NULL;
  CREATE INDEX titles_tvdb ON titles(tvdb_id) WHERE tvdb_id IS NOT NULL;
  CREATE INDEX titles_norm ON titles(norm, kind);
  CREATE INDEX titles_norm_original ON titles(norm_original, kind) WHERE norm_original IS NOT NULL;
  CREATE INDEX titles_votes ON titles(kind, votes DESC);
  CREATE INDEX titles_weighted ON titles(kind, weighted DESC);
  CREATE INDEX titles_trend ON titles(kind, trend DESC);
  CREATE INDEX titles_year ON titles(kind, year DESC);
  CREATE VIRTUAL TABLE titles_fts USING fts5(title, original_title, content='titles', content_rowid='id',
    tokenize="unicode61 remove_diacritics 2", prefix='2 3');
  CREATE TRIGGER titles_ai AFTER INSERT ON titles BEGIN
    INSERT INTO titles_fts(rowid, title, original_title) VALUES (new.id, new.title, new.original_title); END;
  CREATE TRIGGER titles_ad AFTER DELETE ON titles BEGIN
    INSERT INTO titles_fts(titles_fts, rowid, title, original_title) VALUES ('delete', old.id, old.title, old.original_title); END;
  CREATE TRIGGER titles_au AFTER UPDATE OF title, original_title ON titles
    WHEN old.title IS NOT new.title OR old.original_title IS NOT new.original_title BEGIN
    INSERT INTO titles_fts(titles_fts, rowid, title, original_title) VALUES ('delete', old.id, old.title, old.original_title);
    INSERT INTO titles_fts(rowid, title, original_title) VALUES (new.id, new.title, new.original_title); END;

  -- One row once a refresh has finished. Left out of backups, so a restored database knows its catalogue is incomplete.
  CREATE TABLE catalog_state (id INTEGER PRIMARY KEY CHECK (id = 1), refreshed_at TEXT NOT NULL);

  CREATE TABLE episodes (
    id INTEGER PRIMARY KEY, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE,
    season INTEGER NOT NULL, number INTEGER NOT NULL, name TEXT, overview TEXT, air_date TEXT, runtime INTEGER,
    imdb_id TEXT, tvdb_id INTEGER, UNIQUE (title_id, season, number)
  );
  CREATE INDEX episodes_air ON episodes(air_date);
  CREATE INDEX episodes_tvdb ON episodes(tvdb_id) WHERE tvdb_id IS NOT NULL;
  CREATE INDEX episodes_imdb ON episodes(imdb_id) WHERE imdb_id IS NOT NULL;

  CREATE TABLE plays (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    title_id INTEGER NOT NULL REFERENCES titles, episode_id INTEGER REFERENCES episodes,
    watched_at TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX plays_user_time ON plays(user_id, watched_at DESC);
  CREATE INDEX plays_item ON plays(user_id, title_id, episode_id);
  CREATE INDEX plays_episode ON plays(episode_id);
  CREATE INDEX plays_title ON plays(title_id);

  CREATE TABLE user_titles (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles,
    watchlisted_at TEXT, followed_at TEXT, dropped_at TEXT, rating INTEGER CHECK (rating BETWEEN 1 AND 10), rated_at TEXT,
    PRIMARY KEY (user_id, title_id)
  ) WITHOUT ROWID;
  CREATE INDEX user_titles_title ON user_titles(title_id);

  CREATE TABLE lists (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL CHECK (mode IN ('smart','static','remote')),
    kind TEXT NOT NULL CHECK (kind IN ('movie','show')), rules TEXT, url TEXT, shared INTEGER NOT NULL DEFAULT 0,
    feed_token TEXT NOT NULL UNIQUE, refreshed_at TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX lists_user ON lists(user_id);
  CREATE TABLE list_items (
    list_id INTEGER NOT NULL REFERENCES lists ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles,
    position INTEGER NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (list_id, title_id)
  ) WITHOUT ROWID;
  CREATE INDEX list_items_title ON list_items(title_id);

  CREATE TABLE arr_instances (
    id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK (type IN ('sonarr','radarr')), name TEXT NOT NULL,
    url TEXT NOT NULL, api_key TEXT NOT NULL, quality_profile_id INTEGER, root_folder TEXT,
    monitored INTEGER NOT NULL DEFAULT 1, search_on_add INTEGER NOT NULL DEFAULT 0,
    minimum_availability TEXT NOT NULL DEFAULT 'released', tags TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1, synced_at TEXT, error TEXT
  );
  CREATE TABLE arr_library (
    instance_id INTEGER NOT NULL REFERENCES arr_instances ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles,
    arr_id INTEGER NOT NULL, slug TEXT, has_file INTEGER NOT NULL, monitored INTEGER NOT NULL, PRIMARY KEY (instance_id, title_id)
  ) WITHOUT ROWID;
  CREATE INDEX arr_library_title ON arr_library(title_id);
  CREATE TABLE arr_pushes (
    instance_id INTEGER NOT NULL REFERENCES arr_instances ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles,
    list_id INTEGER, status TEXT NOT NULL, error TEXT, attempts INTEGER NOT NULL DEFAULT 1, pushed_at TEXT NOT NULL,
    PRIMARY KEY (instance_id, title_id)
  ) WITHOUT ROWID;
  CREATE TABLE list_targets (
    list_id INTEGER NOT NULL REFERENCES lists ON DELETE CASCADE, instance_id INTEGER NOT NULL REFERENCES arr_instances ON DELETE CASCADE,
    max_per_run INTEGER NOT NULL DEFAULT 25, PRIMARY KEY (list_id, instance_id)
  ) WITHOUT ROWID;

  CREATE TABLE plex_accounts (
    account_id INTEGER PRIMARY KEY, name TEXT NOT NULL, user_id INTEGER REFERENCES users ON DELETE SET NULL
  );

  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY, type TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
    user_id INTEGER REFERENCES users ON DELETE CASCADE, payload TEXT NOT NULL DEFAULT '{}', message TEXT, progress REAL,
    result TEXT, error TEXT, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
  );
  CREATE INDEX jobs_status ON jobs(status, id);
  CREATE INDEX jobs_type ON jobs(type, id DESC);
  `,
  `
  -- Viewings somebody deleted. Plex keeps reporting them, so without this they would come back.
  CREATE TABLE removed_plays (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles,
    season INTEGER, number INTEGER, watched_at TEXT NOT NULL, removed_at TEXT NOT NULL
  );
  CREATE INDEX removed_plays_item ON removed_plays(user_id, title_id);
  CREATE INDEX removed_plays_title ON removed_plays(title_id);

  CREATE TABLE imports (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, name TEXT NOT NULL, source TEXT,
    status TEXT NOT NULL CHECK (status IN ('reading','ready','applying','done','failed','undone')),
    file TEXT, options TEXT NOT NULL, choices TEXT NOT NULL DEFAULT '{}', summary TEXT, report TEXT, error TEXT,
    job_id INTEGER, created_at TEXT NOT NULL, applied_at TEXT
  );
  CREATE INDEX imports_user ON imports(user_id, id DESC);
  -- What an import changed besides plays, with the values before and after, so it can be undone.
  CREATE TABLE import_changes (
    id INTEGER PRIMARY KEY, import_id INTEGER NOT NULL REFERENCES imports ON DELETE CASCADE, type TEXT NOT NULL CHECK (type IN ('state','item','list')),
    title_id INTEGER REFERENCES titles, list_id INTEGER, before TEXT, after TEXT
  );
  CREATE INDEX import_changes_import ON import_changes(import_id, type, title_id);
  CREATE INDEX import_changes_title ON import_changes(title_id) WHERE title_id IS NOT NULL;
  ALTER TABLE plays ADD COLUMN import_id INTEGER REFERENCES imports ON DELETE SET NULL;
  CREATE INDEX plays_import ON plays(import_id) WHERE import_id IS NOT NULL;
  `,
  `
  -- When TMDB was last asked about a title. Empty means not yet.
  ALTER TABLE titles ADD COLUMN tmdb_synced_at TEXT;
  CREATE INDEX titles_tmdb_synced ON titles(tmdb_synced_at, votes DESC);
  `,
  `
  -- Earlier checks left older values in place when TMDB had none, so every title is checked once more.
  UPDATE titles SET tmdb_synced_at = NULL WHERE tmdb_synced_at IS NOT NULL;
  `,
  `
  -- Plex plays that could not be matched to a title. Filled by each sync, and rebuilt when the history is read from the start.
  CREATE TABLE plex_missed (
    account_id INTEGER NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, season INTEGER, number INTEGER, viewed_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX plex_missed_play ON plex_missed(account_id, viewed_at, type, title, coalesce(season, -1), coalesce(number, -1));
  `,
  `
  -- Which titles the Plex server holds, for links into Plex. Replaced as a whole by each library sync, so backups leave it out.
  CREATE TABLE plex_library (title_id INTEGER PRIMARY KEY REFERENCES titles ON DELETE CASCADE, rating_key TEXT NOT NULL);
  `,
  `
  -- Cast, crew and scores of titles somebody has opened. Fetched again when needed, so backups leave it out.
  CREATE TABLE title_details (
    title_id INTEGER PRIMARY KEY REFERENCES titles ON DELETE CASCADE, data TEXT NOT NULL, sources TEXT NOT NULL, fetched_at TEXT NOT NULL
  );
  `,
  `
  -- What is popular on the streaming services used in rules. Fetched again when needed, so backups leave it out.
  CREATE TABLE streaming_charts (
    kind TEXT NOT NULL, country TEXT NOT NULL, service INTEGER NOT NULL, name TEXT NOT NULL, fetched_at TEXT NOT NULL,
    PRIMARY KEY (kind, country, service)
  ) WITHOUT ROWID;
  CREATE TABLE streaming_titles (
    kind TEXT NOT NULL, country TEXT NOT NULL, service INTEGER NOT NULL, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE,
    rank INTEGER NOT NULL, PRIMARY KEY (kind, country, service, title_id)
  ) WITHOUT ROWID;
  CREATE INDEX streaming_titles_title ON streaming_titles(title_id);
  `,
  `
  -- Suggestions. What somebody turned down is theirs and is backed up. The rest is made again when needed.
  ALTER TABLE users ADD COLUMN suggestions INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE rejected_titles (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles, rejected_at TEXT NOT NULL,
    PRIMARY KEY (user_id, title_id)
  ) WITHOUT ROWID;
  CREATE INDEX rejected_titles_title ON rejected_titles(title_id);
  CREATE TABLE similar_titles (title_id INTEGER PRIMARY KEY REFERENCES titles ON DELETE CASCADE, data TEXT NOT NULL, fetched_at TEXT NOT NULL);
  CREATE TABLE suggestions (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, shelf TEXT NOT NULL, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE,
    position INTEGER NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (user_id, shelf, title_id)
  ) WITHOUT ROWID;
  CREATE INDEX suggestions_title ON suggestions(title_id);
  CREATE TABLE suggestion_runs (user_id INTEGER PRIMARY KEY REFERENCES users ON DELETE CASCADE, made_at TEXT NOT NULL);
  `,
  `
  -- Plays somebody does not want to hear about, such as home videos. Kept when the history is read again.
  ALTER TABLE plex_missed ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0;
  `,
  // Stored at sign-in but never read or shown.
  'ALTER TABLE sessions DROP COLUMN user_agent;',
  `
  -- Keywords, people, studios, franchises and age ratings, for filters. Read from TMDB again when needed, so backups leave them out.
  -- Rules hold TMDB's numbers and names, never rows from here.
  CREATE TABLE tags (type TEXT NOT NULL, id INTEGER NOT NULL, name TEXT NOT NULL, norm TEXT NOT NULL, uses INTEGER NOT NULL, PRIMARY KEY (type, id)) WITHOUT ROWID;
  CREATE INDEX tags_uses ON tags(type, uses DESC);
  CREATE TABLE title_tags (type TEXT NOT NULL, tag INTEGER NOT NULL, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE, PRIMARY KEY (type, tag, title_id)) WITHOUT ROWID;
  CREATE INDEX title_tags_title ON title_tags(title_id);
  CREATE TABLE title_facts (title_id INTEGER PRIMARY KEY REFERENCES titles ON DELETE CASCADE, certs TEXT NOT NULL, fetched_at TEXT NOT NULL);
  `,
  `
  -- The rest of a removed viewing, so that Undo can put it back as it was. Empty for viewings removed before this.
  ALTER TABLE removed_plays ADD COLUMN play_id INTEGER;
  ALTER TABLE removed_plays ADD COLUMN source TEXT;
  ALTER TABLE removed_plays ADD COLUMN created_at TEXT;
  ALTER TABLE removed_plays ADD COLUMN import_id INTEGER;
  `,
  `
  -- Everything a rule can test sits in the index itself. The rows are ten times as wide, with summaries and addresses, so filtering
  -- without them is five to ten times as fast. Costs about 200 MB for a full catalogue.
  DROP INDEX titles_votes;
  CREATE INDEX titles_votes ON titles(kind, votes DESC, type, year, end_year, status, rating, weighted, trend, runtime, genres, languages, countries, tmdb_id, tvdb_id, title, original_title);
  DROP INDEX titles_weighted;
  CREATE INDEX titles_weighted ON titles(kind, weighted DESC, type, year, end_year, status, rating, trend, votes, runtime, genres, languages, countries, tmdb_id, tvdb_id, title, original_title);
  DROP INDEX titles_trend;
  CREATE INDEX titles_trend ON titles(kind, trend DESC, type, year, end_year, status, rating, weighted, votes, runtime, genres, languages, countries, tmdb_id, tvdb_id, title, original_title);
  DROP INDEX titles_year;
  CREATE INDEX titles_year ON titles(kind, year DESC, type, end_year, status, rating, weighted, trend, votes, runtime, genres, languages, countries, tmdb_id, tvdb_id, title, original_title);
  `,
  `
  -- Popular lists: charts, public lists by address, and streaming services by country. Which ones there are is backed up. What they
  -- hold is read again when needed.
  CREATE TABLE charts (
    key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, name TEXT NOT NULL, country TEXT, source TEXT NOT NULL, address TEXT, removed INTEGER NOT NULL DEFAULT 0,
    used_at TEXT, fetched_at TEXT, error TEXT, failing_since TEXT
  );
  CREATE TABLE chart_titles (
    chart TEXT NOT NULL REFERENCES charts(key) ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE, rank INTEGER NOT NULL,
    PRIMARY KEY (chart, title_id)
  ) WITHOUT ROWID;
  CREATE INDEX chart_titles_title ON chart_titles(title_id);
  -- Streaming services had tables and rules of their own, with one country for all of them.
  INSERT INTO charts (key, kind, name, country, source, used_at, fetched_at) SELECT 'service:' || kind || ':' || country || ':' || service, kind, name, country, 'TMDB, with data from JustWatch', fetched_at, fetched_at FROM streaming_charts;
  INSERT INTO chart_titles SELECT 'service:' || kind || ':' || country || ':' || service, title_id, rank FROM streaming_titles;
  UPDATE lists SET rules = json_set(rules, '$.charts', json((
    SELECT json_group_array(json_object('key', 'service:' || lists.kind || ':' || json_extract(lists.rules, '$.serviceCountry') || ':' || s.value, 'name',
      coalesce((SELECT c.name FROM streaming_charts c WHERE c.kind = lists.kind AND c.country = json_extract(lists.rules, '$.serviceCountry') AND c.service = s.value), 'Streaming service') || ' · ' || json_extract(lists.rules, '$.serviceCountry')))
    FROM json_each(lists.rules, '$.services') s))) WHERE mode = 'smart' AND json_array_length(rules, '$.services') > 0 AND json_extract(rules, '$.serviceCountry') <> '';
  UPDATE lists SET rules = json_set(rules, '$.sort', CASE WHEN json_array_length(rules, '$.charts') > 0 THEN 'chart' ELSE 'trend' END) WHERE mode = 'smart' AND json_extract(rules, '$.sort') = 'streaming';
  UPDATE lists SET rules = json_remove(rules, '$.services', '$.serviceCountry') WHERE mode = 'smart';
  DROP TABLE streaming_titles;
  DROP TABLE streaming_charts;
  `,
  `
  -- Where a title is on Rotten Tomatoes and Metacritic. Looked up again when needed, so backups leave it out.
  CREATE TABLE title_pages (title_id INTEGER PRIMARY KEY REFERENCES titles ON DELETE CASCADE, tomatoes TEXT, metacritic TEXT, fetched_at TEXT NOT NULL);
  `,
  `
  -- Jellyfin, beside Plex. It only says when an item was last watched, so \`jellyfin_seen\` keeps what was read.
  CREATE TABLE jellyfin_accounts (account_id TEXT PRIMARY KEY, name TEXT NOT NULL, user_id INTEGER REFERENCES users ON DELETE SET NULL) WITHOUT ROWID;
  CREATE TABLE jellyfin_seen (account_id TEXT NOT NULL, item_id TEXT NOT NULL, played_at TEXT NOT NULL, PRIMARY KEY (account_id, item_id)) WITHOUT ROWID;
  CREATE TABLE jellyfin_missed (
    account_id TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, season INTEGER, number INTEGER, viewed_at INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX jellyfin_missed_play ON jellyfin_missed(account_id, viewed_at, type, title, coalesce(season, -1), coalesce(number, -1));
  -- Read again every hour, so backups leave it out.
  CREATE TABLE jellyfin_library (title_id INTEGER PRIMARY KEY REFERENCES titles ON DELETE CASCADE, item_id TEXT NOT NULL);
  `,
  `
  -- Following a show did little that the watchlist does not. What was followed and never started moves there, also in the notes that undo an import.
  CREATE TEMP TABLE moved AS SELECT user_id, title_id FROM user_titles u WHERE followed_at IS NOT NULL AND watchlisted_at IS NULL AND dropped_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM plays p WHERE p.user_id = u.user_id AND p.title_id = u.title_id);
  UPDATE import_changes SET
    before = CASE WHEN json_extract(before, '$.followed_at') IS NULL THEN before ELSE json_set(before, '$.watchlisted_at', coalesce(json_extract(before, '$.watchlisted_at'), json_extract(before, '$.followed_at'))) END,
    after = CASE WHEN json_extract(after, '$.followed_at') IS NULL THEN after ELSE json_set(after, '$.watchlisted_at', coalesce(json_extract(after, '$.watchlisted_at'), json_extract(after, '$.followed_at'))) END
    WHERE type = 'state' AND EXISTS (SELECT 1 FROM moved m JOIN imports i ON i.user_id = m.user_id WHERE i.id = import_changes.import_id AND m.title_id = import_changes.title_id);
  UPDATE user_titles SET watchlisted_at = followed_at WHERE (user_id, title_id) IN (SELECT user_id, title_id FROM moved);
  DROP TABLE moved;
  ALTER TABLE user_titles DROP COLUMN followed_at;
  DELETE FROM user_titles WHERE watchlisted_at IS NULL AND dropped_at IS NULL AND rating IS NULL;
  `,
  `
  -- Whose age ratings somebody wants to see. Empty means the American ones.
  ALTER TABLE users ADD COLUMN country TEXT;
  -- Details kept until now have no artwork, so they are read again when next needed. If that fails, they stay as they are.
  UPDATE title_details SET fetched_at = min(fetched_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-8 days'));
  `,
  `
  -- On how many days a suggestion was on screen, so that one nobody takes up can rest. Backups leave it out.
  CREATE TABLE suggestion_views (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE,
    days INTEGER NOT NULL, last_day TEXT NOT NULL, rest_until TEXT, PRIMARY KEY (user_id, title_id)
  ) WITHOUT ROWID;
  CREATE INDEX suggestion_views_title ON suggestion_views(title_id);
  `,
  // The suggestions kept until now have no rows that say why, so everybody gets new ones.
  'DELETE FROM suggestion_runs;',
  // Where people open Sonarr or Radarr, if that is not the address this server uses.
  "ALTER TABLE arr_instances ADD COLUMN web_url TEXT NOT NULL DEFAULT '';",
  // Plex's own name for a title, which its phone apps open. The next reading of the library fills it in.
  'ALTER TABLE plex_library ADD COLUMN slug TEXT;',
  // The secret part of the address where somebody's calendar app reads their upcoming episodes.
  'ALTER TABLE users ADD COLUMN calendar_token TEXT; CREATE UNIQUE INDEX users_calendar ON users(calendar_token);',
  // Noon UTC stood for a time TVmaze did not know. Shows with upcoming episodes that have only a day are read again, now with their times.
  `
  UPDATE episodes SET air_date = substr(air_date, 1, 10) WHERE air_date LIKE '%T12:00:00.000Z';
  UPDATE titles SET meta_refreshed_at = NULL WHERE id IN (SELECT title_id FROM episodes WHERE length(air_date) = 10 AND air_date >= date('now', '-1 day') AND air_date < '9999');
  `,
];

export function openDb(file: string): Db {
  const d = new Database(file);
  d.pragma('journal_mode = WAL');
  d.pragma('synchronous = NORMAL');
  d.pragma('foreign_keys = ON');
  d.pragma('busy_timeout = 15000');
  d.pragma('cache_size = -64000');
  d.pragma('mmap_size = 2147483648'); // read through the system's file cache, which gives memory back when others need it
  d.pragma('temp_store = MEMORY');
  return d;
}

export function migrate(d: Db) {
  const current = d.pragma('user_version', { simple: true }) as number;
  if (current > migrations.length) {
    throw new Error(`The database was written by a newer version of Curatarr (schema ${current}). Upgrade the app, or restore an older backup.`);
  }
  for (let i = current; i < migrations.length; i++) {
    d.transaction(() => {
      d.exec(migrations[i]!);
      d.pragma(`user_version = ${i + 1}`);
    })();
  }
}

export const dbPath = () => path.join(config.dataDir, 'curatarr.db');

export function initDb(file = dbPath()) {
  db = openDb(file);
  migrate(db);
  return db;
}

export const now = () => new Date().toISOString();
export const get = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).get(...p) as T | undefined;
export const all = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).all(...p) as T[];
/** How many writes are waiting or under way here. The catalogue worker reads it, and holds back its next batch until there are none. */
export const writers = new Int32Array(new SharedArrayBuffer(4));
const writing = <T>(fn: () => T): T => {
  Atomics.add(writers, 0, 1);
  try { return fn(); } finally { Atomics.sub(writers, 0, 1); Atomics.notify(writers, 0); }
};
export const run = (sql: string, ...p: unknown[]) => writing(() => db.prepare(sql).run(...p));
/** Takes the write lock at the start. A transaction that reads first cannot wait for the lock later: SQLite fails it at once if the catalogue worker wrote in between. */
export const tx = <T>(fn: () => T): T => writing(() => db.transaction(fn).immediate());
