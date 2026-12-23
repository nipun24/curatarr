import { AppError } from './auth.ts';
import { all, get, now, run, tx } from './db.ts';
import { getTitle } from './lookup.ts';

const AIRED = "(e.air_date IS NULL OR e.air_date <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))";
export const DUPLICATE_HOURS = 6;

interface PlayInput { userId: number; titleId: number; episodeId?: number | null; at: string; source: string; importId?: number }

/** Plays reported automatically are skipped if the same item was logged within six hours, since Plex, Jellyfin, Trakt and webhooks often report the same viewing. */
export function addPlay(p: PlayInput): boolean {
  const ep = p.episodeId ?? null;
  const t = Date.parse(p.at);
  if (Number.isNaN(t)) throw new AppError(400, 'Invalid date');
  const at = new Date(t).toISOString();
  const win = p.source === 'manual' ? 0 : DUPLICATE_HOURS * 3600_000;
  if (get('SELECT 1 FROM plays WHERE user_id = ? AND title_id = ? AND episode_id IS ? AND watched_at BETWEEN ? AND ?',
    p.userId, p.titleId, ep, new Date(t - win).toISOString(), new Date(t + win).toISOString())) return false;
  // Plex and Jellyfin keep reporting a viewing after it is deleted here. A viewing that began after the deletion is a new one.
  if ((p.source === 'plex' || p.source === 'jellyfin') && get(`SELECT 1 FROM removed_plays r LEFT JOIN episodes e ON e.id = ? WHERE r.user_id = ? AND r.title_id = ? AND r.season IS e.season AND r.number IS e.number
    AND r.watched_at BETWEEN ? AND ? AND r.removed_at >= ?`, ep, p.userId, p.titleId, new Date(t - win).toISOString(), new Date(t + win).toISOString(), at)) return false;
  run('INSERT INTO plays (user_id, title_id, episode_id, watched_at, source, created_at, import_id) VALUES (?, ?, ?, ?, ?, ?, ?)', p.userId, p.titleId, ep, at, p.source, now(), p.importId ?? null);
  // Watching something takes it off the watchlist, unless it was put back on after that viewing.
  run('UPDATE user_titles SET watchlisted_at = NULL WHERE user_id = ? AND title_id = ? AND watchlisted_at <= ?', p.userId, p.titleId, at);
  return true;
}

/** Deletes viewings and remembers them, so that reading Plex or Jellyfin does not bring them back. */
export function removePlays(userId: number, where: 'id' | 'title_id' | 'episode_id', value: number): number {
  return tx(() => {
    const at = now();
    run(`INSERT INTO removed_plays (user_id, title_id, season, number, watched_at, removed_at, play_id, source, created_at, import_id) SELECT p.user_id, p.title_id, e.season, e.number, p.watched_at, ?, p.id, p.source, p.created_at, p.import_id FROM plays p LEFT JOIN episodes e ON e.id = p.episode_id WHERE p.user_id = ? AND p.${where} = ?`, at, userId, value);
    return run(`DELETE FROM plays WHERE user_id = ? AND ${where} = ?`, userId, value).changes;
  });
}

/** Puts removed viewings back with their date and source. Numbers of removed viewings can be given out again, so the last removal counts. */
export function restorePlays(userId: number, ids: number[]): number {
  return tx(() => ids.filter((id) => {
    const r = get<any>('SELECT rowid, * FROM removed_plays WHERE user_id = ? AND play_id = ? ORDER BY removed_at DESC, rowid DESC LIMIT 1', userId, id);
    if (!r) return false;
    const ep = r.season === null ? null : get<{ id: number }>('SELECT id FROM episodes WHERE title_id = ? AND season = ? AND number = ?', r.title_id, r.season, r.number)?.id;
    if (ep === undefined) return false; // the episode is gone from the catalogue
    run('DELETE FROM removed_plays WHERE rowid = ?', r.rowid);
    if (get('SELECT 1 FROM plays WHERE user_id = ? AND title_id = ? AND episode_id IS ? AND watched_at = ?', userId, r.title_id, ep, r.watched_at)) return true;
    run('INSERT INTO plays (user_id, title_id, episode_id, watched_at, source, created_at, import_id) VALUES (?, ?, ?, ?, ?, ?, (SELECT id FROM imports WHERE id = ?))', userId, r.title_id, ep, r.watched_at, r.source, r.created_at, r.import_id);
    return true;
  }).length);
}

interface StatePatch { watchlist?: boolean; followed?: boolean; dropped?: boolean; rating?: number | null }
export function setState(userId: number, titleId: number, s: StatePatch, at = now()) {
  run('INSERT INTO user_titles (user_id, title_id) VALUES (?, ?) ON CONFLICT DO NOTHING', userId, titleId);
  const set = (col: 'watchlisted_at' | 'followed_at' | 'dropped_at', on: boolean) => on
    ? run(`UPDATE user_titles SET ${col} = coalesce(${col}, ?) WHERE user_id = ? AND title_id = ?`, at, userId, titleId)
    : run(`UPDATE user_titles SET ${col} = NULL WHERE user_id = ? AND title_id = ?`, userId, titleId);
  if (s.watchlist !== undefined) set('watchlisted_at', s.watchlist);
  if (s.followed !== undefined) set('followed_at', s.followed);
  if (s.dropped !== undefined) set('dropped_at', s.dropped);
  if (s.rating !== undefined) run('UPDATE user_titles SET rating = ?, rated_at = ? WHERE user_id = ? AND title_id = ?', s.rating, s.rating === null ? null : at, userId, titleId);
  run('DELETE FROM user_titles WHERE user_id = ? AND title_id = ? AND watchlisted_at IS NULL AND followed_at IS NULL AND dropped_at IS NULL AND rating IS NULL', userId, titleId);
}

/** Marks episodes watched. `at` may be 'aired' to use each episode's own air date. */
export function watchEpisodes(userId: number, ids: number[], at: string) {
  return tx(() => {
    let n = 0;
    for (const id of ids) {
      const e = get<{ title_id: number; air_date: string | null }>('SELECT title_id, air_date FROM episodes WHERE id = ?', id);
      if (!e) continue;
      const when = at === 'aired' ? (e.air_date && e.air_date < now() ? e.air_date : now()) : at;
      if (addPlay({ userId, titleId: e.title_id, episodeId: id, at: when, source: 'manual' })) n++;
    }
    return n;
  });
}
export const unwatchEpisodes = (userId: number, ids: number[]) =>
  tx(() => ids.reduce((n, id) => n + removePlays(userId, 'episode_id', id), 0));

// Lookups in plays name the title as well as the episode. Without it, SQLite reads the user's whole history for every episode.
const SHOW_PROGRESS = `
  WITH mine AS (SELECT title_id, max(watched_at) last FROM plays WHERE user_id = @user AND episode_id IS NOT NULL GROUP BY title_id
    UNION SELECT title_id, followed_at FROM user_titles WHERE user_id = @user AND followed_at IS NOT NULL),
  shows AS (SELECT title_id, max(last) last FROM mine GROUP BY title_id),
  prog AS (SELECT s.title_id, s.last, count(e.id) aired, count(CASE WHEN EXISTS (SELECT 1 FROM plays p WHERE p.user_id = @user AND p.title_id = e.title_id AND p.episode_id = e.id) THEN 1 END) watched
    FROM shows s LEFT JOIN episodes e ON e.title_id = s.title_id AND e.season > 0 AND ${AIRED} GROUP BY s.title_id)`;

export interface ShowRow { title_id: number; last: string; aired: number; watched: number; dropped_at: string | null; rating: number | null; status: string | null }
export const showProgress = (userId: number) => (all<ShowRow>(
  `${SHOW_PROGRESS} SELECT prog.*, u.dropped_at, u.rating, t.status FROM prog JOIN titles t ON t.id = prog.title_id LEFT JOIN user_titles u ON u.user_id = @user AND u.title_id = prog.title_id ORDER BY prog.last DESC`, { user: userId }));

export interface Episode { id: number; title_id: number; season: number; number: number; name: string | null; overview: string | null; air_date: string | null; runtime: number | null }
/** The episode after the furthest one watched, so skipping an early episode does not hold a show back. */
export const nextEpisode = (userId: number, titleId: number) => get<Episode>(
  `SELECT e.* FROM episodes e WHERE e.title_id = @title AND e.season > 0 AND ${AIRED}
   AND NOT EXISTS (SELECT 1 FROM plays p WHERE p.user_id = @user AND p.title_id = e.title_id AND p.episode_id = e.id)
   ORDER BY (e.season * 100000 + e.number) < coalesce((SELECT max(x.season * 100000 + x.number) FROM plays p JOIN episodes x ON x.id = p.episode_id WHERE p.user_id = @user AND p.title_id = @title AND x.season > 0), 0), e.season, e.number LIMIT 1`,
  { user: userId, title: titleId });

export const publicEpisode = (e: Episode) => ({
  id: e.id, season: e.season, number: e.number, name: e.name, overview: e.overview, runtime: e.runtime,
  airDate: e.air_date?.startsWith('9999') ? null : e.air_date, aired: !e.air_date || e.air_date <= now(),
});

/** One entry per episode in order: watched, aired or upcoming. Drawn as the season strip. */
export const episodeStrip = (userId: number, titleId: number) => {
  const rows = all<{ season: number; aired: number; watched: number }>(
    `SELECT e.season, ${AIRED} aired, EXISTS (SELECT 1 FROM plays p WHERE p.user_id = ? AND p.title_id = e.title_id AND p.episode_id = e.id) watched FROM episodes e WHERE e.title_id = ? AND e.season > 0 ORDER BY e.season, e.number`, userId, titleId);
  const seasons: string[] = [];
  let cur = -1;
  for (const r of rows) {
    if (r.season !== cur) { seasons.push(''); cur = r.season; }
    seasons[seasons.length - 1] += r.watched ? 'w' : r.aired ? 'a' : 'u';
  }
  return seasons;
};

/** Episodes from yesterday to `days` days ahead (a day either side, for time zones), of shows somebody watches, follows or plans to watch, and has not dropped. */
export function upcoming(userId: number, days: number) {
  const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  return all<Episode & { show: string }>(
    `SELECT e.*, t.title show FROM episodes e JOIN titles t ON t.id = e.title_id WHERE e.season > 0 AND e.air_date >= ? AND e.air_date < ? AND e.title_id IN (
       SELECT title_id FROM plays WHERE user_id = ? AND episode_id IS NOT NULL UNION SELECT title_id FROM user_titles WHERE user_id = ? AND (followed_at IS NOT NULL OR watchlisted_at IS NOT NULL))
     AND NOT EXISTS (SELECT 1 FROM user_titles d WHERE d.user_id = ? AND d.title_id = e.title_id AND d.dropped_at IS NOT NULL)
     ORDER BY e.air_date, t.title, e.season, e.number LIMIT 500`, day(-1), day(days + 1), userId, userId, userId);
}

export function userState(userId: number, titleId: number) {
  const s = get<any>('SELECT * FROM user_titles WHERE user_id = ? AND title_id = ?', userId, titleId);
  const p = get<{ n: number; last: string | null }>('SELECT count(*) n, max(watched_at) last FROM plays WHERE user_id = ? AND title_id = ?', userId, titleId)!;
  return { watchlist: !!s?.watchlisted_at, followed: !!s?.followed_at, dropped: !!s?.dropped_at, rating: s?.rating ?? null, plays: p.n, lastWatched: p.last };
}

export function markMovie(userId: number, titleId: number, at: string) {
  if (getTitle(titleId).kind !== 'movie') throw new AppError(400, 'Mark individual episodes for shows');
  return addPlay({ userId, titleId, at, source: 'manual' });
}

/** Moves a viewing to another time. */
export function movePlay(userId: number, playId: number, at: string) {
  const p = get<{ title_id: number }>('SELECT title_id FROM plays WHERE id = ? AND user_id = ?', playId, userId);
  if (!p) throw new AppError(404, 'That entry does not exist');
  if (Date.parse(at) > Date.now() + 60_000) throw new AppError(400, 'Choose a time that has passed');
  run('UPDATE plays SET watched_at = ? WHERE id = ?', new Date(at).toISOString(), playId);
}
const lastPlay = (userId: number, titleId: number, episodeId: number | null) =>
  get<{ id: number }>('SELECT id FROM plays WHERE user_id = ? AND title_id = ? AND episode_id IS ? ORDER BY id DESC LIMIT 1', userId, titleId, episodeId)!.id;
/** Records a movie, or the next episode of a show, as watched now. */
export function trackNext(userId: number, titleId: number): { playId: number; episode: Episode | null } {
  const t = getTitle(titleId), e = t.kind === 'show' ? nextEpisode(userId, titleId) : undefined;
  if (t.kind === 'show' && !e) throw new AppError(409, `There is no aired episode of ${t.title} left to watch`);
  addPlay({ userId, titleId, episodeId: e?.id ?? null, at: now(), source: 'manual' });
  return { playId: lastPlay(userId, titleId, e?.id ?? null), episode: e ?? null };
}

export function stats(userId: number) {
  return get<{ movies: number; episodes: number; minutes: number; shows: number }>(
    `SELECT count(CASE WHEN p.episode_id IS NULL THEN 1 END) movies, count(p.episode_id) episodes, count(DISTINCT CASE WHEN p.episode_id IS NOT NULL THEN p.title_id END) shows,
     coalesce(sum(coalesce(e.runtime, t.runtime, 0)), 0) minutes FROM plays p JOIN titles t ON t.id = p.title_id LEFT JOIN episodes e ON e.id = p.episode_id WHERE p.user_id = ?`, userId)!;
}
