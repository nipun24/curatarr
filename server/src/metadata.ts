import fs from 'node:fs';
import path from 'node:path';
import { call, instances, lookup, rememberLookup } from './arr.ts';
import { offlineEpisodes } from './catalog/refresh.ts';
import { config, dirs } from './config.ts';
import { all, get, now, run, tx } from './db.ts';
import { errText, log } from './log.ts';
import { HttpError, json, request } from './net.ts';
import { describe, hasTmdb, hasTvdb, tmdb, tmdbPoster, tvdbShow } from './sources.ts';
import type { Title } from './titles.ts';

interface Ep { season: number; number: number; name?: string | null; overview?: string | null; airDate?: string | null; runtime?: number | null; tvdb?: number | null; imdb?: string | null }
interface ShowMeta { source: string; status?: string | null; overview?: string | null; poster?: string | null; tvmazeId?: number; tvdbId?: number; episodes: Ep[] }

const NEVER = '9999-12-31'; // announced without a date, so not yet aired
const strip = (html?: string | null) => html?.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim() || null;

async function fromTvdb(t: Title): Promise<ShowMeta | undefined> {
  const s = hasTvdb() ? await tvdbShow(t) : undefined;
  return s && {
    source: 'TVDB', tvdbId: s.id, status: s.status, overview: s.overview, poster: s.poster,
    episodes: s.episodes.map((e) => ({ season: e.seasonNumber, number: e.number, name: e.name, overview: e.overview, airDate: e.aired || NEVER, runtime: e.runtime, tvdb: e.id })),
  };
}

async function fromSonarr(t: Title): Promise<ShowMeta | undefined> {
  const lib = get<{ instance_id: number; arr_id: number }>('SELECT l.instance_id, l.arr_id FROM arr_library l JOIN arr_instances i ON i.id = l.instance_id WHERE l.title_id = ? AND i.type = ? AND i.enabled = 1', t.id, 'sonarr');
  const i = lib && instances('show').find((x) => x.id === lib.instance_id);
  if (!lib || !i) return undefined;
  const [s, eps] = await Promise.all([call<any>(i, `/series/${lib.arr_id}`), call<any[]>(i, `/episode?seriesId=${lib.arr_id}`)]);
  return {
    source: 'Sonarr', status: s.status, overview: s.overview, poster: s.images?.find((x: any) => x.coverType === 'poster')?.remoteUrl,
    episodes: eps.map((e) => ({ season: e.seasonNumber, number: e.episodeNumber, name: e.title, overview: e.overview, airDate: e.airDateUtc ?? NEVER, runtime: e.runtime || null, tvdb: e.tvdbId || null })),
  };
}

async function fromTvmaze(t: Title): Promise<ShowMeta | undefined> {
  let id = t.tvmaze_id;
  for (const q of [t.imdb_id && `imdb=${t.imdb_id}`, t.tvdb_id && `thetvdb=${t.tvdb_id}`]) {
    if (id || !q) continue;
    try { id = (await json<{ id: number }>(`${config.tvmazeUrl}/lookup/shows?${q}`)).id; } catch (e) { if (!(e instanceof HttpError && e.status === 404)) throw e; }
  }
  if (!id) return undefined;
  const s = await json<any>(`${config.tvmazeUrl}/shows/${id}?embed=episodes`);
  return {
    source: 'TVmaze', tvmazeId: id, status: s.status, overview: strip(s.summary), poster: s.image?.original ?? s.image?.medium,
    episodes: (s._embedded?.episodes ?? []).filter((e: any) => e.number).map((e: any) => ({ season: e.season, number: e.number, name: e.name, overview: strip(e.summary), airDate: e.airstamp ? new Date(e.airstamp).toISOString() : NEVER, runtime: e.runtime })),
  };
}

async function fromTmdb(t: Title): Promise<ShowMeta | undefined> {
  if (!t.tmdb_id || !hasTmdb()) return undefined;
  const s = await tmdb(`/tv/${t.tmdb_id}`);
  const episodes: Ep[] = [];
  for (const season of s.seasons ?? []) {
    const r = await tmdb(`/tv/${t.tmdb_id}/season/${season.season_number}`);
    for (const e of r.episodes ?? []) episodes.push({ season: e.season_number, number: e.episode_number, name: e.name, overview: e.overview, airDate: e.air_date || NEVER, runtime: e.runtime });
  }
  return { source: 'TMDB', status: s.status, overview: s.overview, poster: tmdbPoster(s.poster_path), episodes };
}

async function fromImdbFile(t: Title): Promise<ShowMeta | undefined> {
  if (!t.imdb_id) return undefined;
  const eps = await offlineEpisodes(dirs().cache, t.imdb_id);
  return eps.length ? { source: 'IMDb dataset', episodes: eps } : undefined;
}

const normStatus = (s?: string | null) => (!s ? null : /ended|cancel/i.test(s) ? 'ended' : /upcoming|development|planned|production/i.test(s) ? 'upcoming' : 'continuing');

export function storeShow(t: Title, m: ShowMeta) {
  // TVDB and TMDB give a day only. An exact time that is already known for that day is kept.
  tx(() => {
    run(`UPDATE titles SET status = coalesce(?, status), overview = coalesce(?, overview), poster_url = coalesce(?, poster_url), tvmaze_id = coalesce(?, tvmaze_id), tvdb_id = coalesce(?, tvdb_id), meta_source = ?, meta_refreshed_at = ? WHERE id = ?`,
      normStatus(m.status), m.overview || null, m.poster || null, m.tvmazeId ?? null, m.tvdbId ?? null, m.source, now(), t.id);
    const seen = new Set<string>();
    for (const e of m.episodes) {
      if (e.season < 0 || e.number < 1) continue;
      seen.add(`${e.season}x${e.number}`);
      run(`INSERT INTO episodes (title_id, season, number, name, overview, air_date, runtime, tvdb_id, imdb_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET name = coalesce(excluded.name, name), overview = coalesce(excluded.overview, overview), air_date = CASE WHEN length(excluded.air_date) = 10 AND length(air_date) > 10 AND abs(julianday(excluded.air_date) - julianday(substr(air_date, 1, 10))) <= 1 THEN air_date ELSE coalesce(excluded.air_date, air_date) END,
        runtime = coalesce(excluded.runtime, runtime), tvdb_id = coalesce(excluded.tvdb_id, tvdb_id), imdb_id = coalesce(excluded.imdb_id, imdb_id)`,
        t.id, e.season, e.number, e.name || null, e.overview || null, e.airDate ?? null, e.runtime || null, e.tvdb ?? null, e.imdb ?? null);
    }
    // Drop episodes the source no longer lists, unless somebody has watched them.
    if (seen.size) {
      for (const e of all<{ id: number; season: number; number: number }>('SELECT id, season, number FROM episodes e WHERE title_id = ? AND season > 0 AND NOT EXISTS (SELECT 1 FROM plays p WHERE p.episode_id = e.id)', t.id)) {
        if (!seen.has(`${e.season}x${e.number}`)) run('DELETE FROM episodes WHERE id = ?', e.id);
      }
    }
  });
}

/**
 * TMDB describes the show, and the first source that has its episodes fills them in. Sonarr comes second, as its episodes are TVDB's
 * and numbered the same way. Whatever was fetched last stays in the database if every source disappears.
 */
const EPISODES: [string, (t: Title) => Promise<ShowMeta | undefined>][] = [['TVDB', fromTvdb], ['Sonarr', fromSonarr], ['TMDB', fromTmdb], ['TVmaze', fromTvmaze], ['IMDb dataset', fromImdbFile]];
export async function refreshShow(t: Title): Promise<string> {
  const errors: string[] = [];
  let about: { overview: string | null; poster: string | null } | undefined;
  if (hasTmdb()) {
    try { about = await describe(t); t = get<Title>('SELECT * FROM titles WHERE id = ?', t.id) ?? t; } catch (e) { errors.push(errText(e)); }
  }
  for (const [name, source] of EPISODES) {
    try {
      const m = await source(t);
      if (m?.episodes.length) {
        // Keep richer stored data in preference to bare season numbers from the offline file.
        if (name === 'IMDb dataset' && t.meta_source && t.meta_source !== name) break;
        storeShow(t, { ...m, overview: about?.overview || m.overview, poster: about?.poster || m.poster });
        return name;
      }
    } catch (e) {
      errors.push(errText(e));
      if (t.meta_source === name) break; // a short outage should not swap good episodes for a source that numbers them differently
    }
  }
  run('UPDATE titles SET meta_refreshed_at = ? WHERE id = ?', now(), t.id);
  if (errors.length) throw new Error(errors.join('; '));
  return t.meta_source ?? 'none';
}

const inflight = new Map<number, Promise<unknown>>();
export const lookupsBusy = () => inflight.size > 0;
/** Shares one fetch between callers asking for the same thing at once. */
function once<T>(id: number, fn: () => Promise<T>): Promise<T> {
  const cur = inflight.get(id);
  if (cur) return cur as Promise<T>;
  const p = fn().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}
/** Why the last attempt failed, for the title page. Kept in memory, as the next attempt replaces it. */
const problems = new Map<number, string>();
export const refreshState = (id: number) => ({ refreshing: inflight.has(id), problem: problems.get(id) ?? null });
export const refreshShowOnce = (t: Title) => once(t.id, async () => {
  try { const source = await refreshShow(t); problems.delete(t.id); return source; } catch (e) { problems.set(t.id, errText(e)); throw e; }
});
export const refreshMovieOnce = (t: Title) => once(t.id, () => refreshMovie(t));

export async function refreshMovie(t: Title) {
  const errors: string[] = [];
  if (hasTmdb()) {
    try { if (await describe(t)) return; } catch (e) { errors.push(errText(e)); }
  }
  for (const i of instances('movie')) {
    try {
      const hit = await lookup(i, t);
      if (hit) { rememberLookup(t, hit); run('UPDATE titles SET meta_source = ?, meta_refreshed_at = ? WHERE id = ?', 'Radarr', now(), t.id); return; }
    } catch (e) { errors.push(errText(e)); }
  }
  run('UPDATE titles SET meta_refreshed_at = ? WHERE id = ?', now(), t.id);
  if (errors.length) log.debug('No movie details', { title: t.title, errors: errors.join('; ') });
}
export const canDescribeMovies = () => instances('movie').length > 0 || hasTmdb();

/** Refreshes shows somebody is watching: running shows twice a day, finished ones monthly. */
export async function refreshTracked(progress: (m: string, f?: number) => void) {
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const rows = all<Title>(
    `SELECT t.* FROM titles t WHERE t.kind = 'show' AND (EXISTS (SELECT 1 FROM plays p WHERE p.title_id = t.id) OR EXISTS (SELECT 1 FROM user_titles u WHERE u.title_id = t.id AND u.watchlisted_at IS NOT NULL))
     AND (t.meta_refreshed_at IS NULL OR t.meta_refreshed_at < CASE WHEN t.status = 'ended' THEN ? ELSE ? END) ORDER BY t.meta_refreshed_at LIMIT 2000`, ago(24 * 30), ago(11));
  let failed = 0, streak = 0;
  for (const [i, t] of rows.entries()) {
    progress(`${t.title}`, i / rows.length);
    let source = '';
    try { source = await refreshShowOnce(t) as string; streak = 0; } catch (e) {
      failed++;
      if (++streak >= 10) throw new Error(`Stopped after 10 failures in a row: ${errText(e)}`);
    }
    await new Promise((r) => setTimeout(r, source === 'TVmaze' || !source ? 550 : 100)); // TVmaze allows 20 calls in 10 seconds
  }
  return { refreshed: rows.length - failed, failed };
}

const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
let slots = 12;
const waiting: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (slots > 0) slots--; else await new Promise<void>((r) => waiting.push(r));
  try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else slots++; }
}
const posterFile = (id: number) => Object.values(TYPES).map((x) => path.join(dirs().images, `${id}.${x}`)).find((f) => fs.existsSync(f));

async function savePicture(url: string, base: string): Promise<string> {
  const res = await request(url, { timeout: 15_000, retries: 1 });
  const ext = TYPES[(res.headers.get('content-type') ?? '').split(';')[0]!];
  if (!res.ok || !ext) throw new Error(`picture answered ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > 15 * 1024 * 1024) throw new Error('picture is too large');
  const file = `${base}.${ext}`;
  fs.writeFileSync(`${file}.part`, body);
  fs.renameSync(`${file}.part`, file);
  return file;
}

const photos = new Map<string, Promise<string | undefined>>();
const SIZES = { cast: 'w185', backdrop: 'w1280' };
/** A cast photo or a title's artwork, kept locally like the posters, so browsers never contact TMDB. `name` must already be checked. */
export function tmdbPicture(kind: keyof typeof SIZES, name: string): Promise<string | undefined> {
  const dir = path.join(dirs().images, kind), base = path.join(dir, name.replace(/\.\w+$/, ''));
  const have = Object.values(TYPES).map((x) => `${base}.${x}`).find((f) => fs.existsSync(f));
  if (have) return Promise.resolve(have);
  let p = photos.get(name);
  if (!p) {
    fs.mkdirSync(dir, { recursive: true });
    p = limited(() => savePicture(`https://image.tmdb.org/t/p/${SIZES[kind]}/${name}`, base)).catch((e) => { log.debug('No picture', { name, error: errText(e) }); return undefined; }).finally(() => photos.delete(name));
    photos.set(name, p);
  }
  return p;
}

/** Returns a local poster file, fetching it the first time it is needed. */
export async function poster(t: Title): Promise<string | undefined> {
  const have = posterFile(t.id);
  if (have) return have;
  if (!t.poster_url && t.poster_checked_at && Date.now() - Date.parse(t.poster_checked_at) < 7 * 86400_000) return undefined;
  if (!t.poster_url && t.kind === 'movie' && !canDescribeMovies()) return undefined;
  return once(-t.id, () => limited(async () => {
    try {
      let url = t.poster_url;
      if (!url) {
        if (t.kind === 'movie') await refreshMovie(t); else await refreshShowOnce(t).catch(() => {});
        url = get<Title>('SELECT * FROM titles WHERE id = ?', t.id)?.poster_url ?? null;
      }
      if (!url) return undefined;
      return await savePicture(url.replace('/t/p/original/', '/t/p/w500/'), path.join(dirs().images, String(t.id)));
    } catch (e) {
      log.debug('No poster', { title: t.title, error: errText(e) });
      return undefined;
    } finally {
      run('UPDATE titles SET poster_checked_at = ? WHERE id = ?', now(), t.id);
    }
  }));
}
