import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { z } from 'zod';
import { addToInstance, getInstance, kindOf, pullLibrary, recordPush } from '../arr.ts';
import { AppError, requireAdmin, requireUser } from '../auth.ts';
import { catalogReady } from '../catalog/index.ts';
import { all, get, now, tx } from '../db.ts';
import { ageRatings, searchTags, TAG_TYPES } from '../facts.ts';
import { checkReferences, countMatches, evaluate, Rules } from '../lists.ts';
import { getTitle } from '../lookup.ts';
import { details, PHOTO } from '../details.ts';
import { canDescribeMovies, castPhoto, poster, refreshMovie, refreshMovieOnce, refreshShowOnce, refreshState } from '../metadata.ts';
import { plexLink } from '../plex.ts';
import { searchBest } from '../search.ts';
import { publicTitle, resolveTitle, ensureEpisode, type Title } from '../titles.ts';
import { statistics } from '../stats.ts';
import { keepFresh, reject, SIZE, suggested } from '../suggest.ts';
import { choices, ensureStreaming } from '../streaming.ts';
import * as track from '../tracking.ts';
import { idOf, parse } from './util.ts';

const When = z.union([z.literal('aired'), z.iso.datetime({ offset: true })]).optional();
const Kind = z.enum(['movie', 'show']);
const Page = z.object({ page: z.coerce.number().int().min(1).default(1), size: z.coerce.number().int().min(1).max(200).default(60) });

/** Adds each title's state for this user, in one query for the whole page. */
export function decorate(userId: number, titles: Title[]) {
  if (!titles.length) return [];
  const marks = titles.map(() => '?').join(',');
  const ids = titles.map((t) => t.id);
  const st = new Map(all<any>(`SELECT * FROM user_titles WHERE user_id = ? AND title_id IN (${marks})`, userId, ...ids).map((r) => [r.title_id, r]));
  const seen = new Set(all<any>(`SELECT DISTINCT title_id FROM plays WHERE user_id = ? AND title_id IN (${marks})`, userId, ...ids).map((r) => r.title_id));
  const lib = new Map(all<any>(`SELECT title_id, max(has_file) f FROM arr_library WHERE title_id IN (${marks}) GROUP BY title_id`, ...ids).map((r) => [r.title_id, r.f]));
  return titles.map((t) => ({
    ...publicTitle(t), overview: undefined, watched: seen.has(t.id), watchlist: !!st.get(t.id)?.watchlisted_at, dropped: !!st.get(t.id)?.dropped_at,
    myRating: st.get(t.id)?.rating ?? null, library: lib.has(t.id) ? (lib.get(t.id) ? 'available' : 'missing') : null,
  }));
}

/** Shows with aired episodes left to watch, the one watched last first. */
const underway = (uid: number) => track.showProgress(uid).filter((s) => !s.dropped_at && s.watched < s.aired);
const upNext = (uid: number, titleId: number) => {
  const e = track.nextEpisode(uid, titleId);
  return { next: e ? track.publicEpisode(e) : null, known: !!e || !!get('SELECT 1 FROM episodes WHERE title_id = ?', titleId) };
};
/** Movies this person may have seen: what is talked about now that fits their taste, on the watchlist or not. */
function maybeSeen(uid: number, limit: number): Title[] {
  const near = suggested(uid, 'seen', limit);
  if (near.length) return near;
  // Before the first suggestions are made, or with them turned off: the year's movies, by how much they are talked about.
  const no = new Set(all<{ title_id: number }>('SELECT title_id FROM rejected_titles WHERE user_id = ?', uid).map((r) => r.title_id));
  return evaluate(Rules.parse({ kind: 'movie', hideWatched: true, hideDropped: true, lastYears: 1 }), uid, limit + no.size).filter((t) => !no.has(t.id)).slice(0, limit);
}

/**
 * One grid from several sources, in an order that changes daily. Each source keeps its own order, so whatever part of the grid
 * fits on the screen still holds the best of each. A title found twice appears once.
 */
function mix(uid: number, sources: [string, (Title & { reason?: string })[]][]) {
  let x = [...`${uid} ${new Date().toISOString().slice(0, 10)}`].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 2147483647, 7) || 1;
  const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
  const queues = sources.map(([from, rows]) => rows.map((t) => ({ t, from }))), out: { t: Title & { reason?: string }; from: string }[] = [], seen = new Set<number>();
  for (let left = queues.reduce((n, q) => n + q.length, 0); left > 0; left--) {
    let pick = random() * left, q = queues.find((q) => (pick -= q.length) < 0)!;
    const next = q.shift()!;
    if (!seen.has(next.t.id)) { seen.add(next.t.id); out.push(next); }
  }
  const shown = decorate(uid, out.map((o) => o.t));
  return shown.map((t, i) => ({ ...t, from: out[i]!.from, reason: out[i]!.t.reason ?? null }));
}

const IDLE = 60 * 86400_000;
type Row = track.ShowRow & { episode: track.Episode };
/**
 * Shows somebody is watching now, without those left halfway. A show that waited for new episodes was not left: what counts
 * is how long its next episode has been there.
 */
function inProgress(uid: number): { current: Row[]; total: number } {
  const current: Row[] = [], idle = new Date(Date.now() - IDLE).toISOString(), shows = underway(uid);
  for (const s of shows) {
    if (current.length >= 3) break;
    const episode = track.nextEpisode(uid, s.title_id);
    if (!episode) continue;
    if (!(s.watched > 0 && s.last <= idle && (!episode.air_date || episode.air_date <= idle))) current.push({ ...s, episode });
  }
  return { total: shows.length, current };
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireUser);

  app.get('/search', async (req) => {
    const q = parse(z.object({ q: z.string().max(200), kind: Kind.optional(), limit: z.coerce.number().int().min(1).max(60).default(30) }), req.query);
    return decorate(req.user!.id, await searchBest(q.q, q.kind, q.limit, req.user!.id));
  });
  app.post('/discover', async (req) => {
    const r = parse(Rules, (req.body as any)?.rules);
    const { page, size } = parse(Page, req.body);
    checkReferences(r, req.user!);
    await ensureStreaming(r);
    return decorate(req.user!.id, evaluate(r, req.user!.id, size, (page - 1) * size));
  });
  /** Apart from the titles, so that counting never holds them up. */
  app.post('/discover/total', async (req) => {
    const r = parse(Rules, (req.body as any)?.rules);
    checkReferences(r, req.user!);
    await ensureStreaming(r);
    return { total: countMatches(r, req.user!.id) };
  });
  app.get('/facets', async () => facets());
  app.get('/tags', async (req) => { const q = parse(z.object({ type: z.enum(TAG_TYPES), q: z.string().max(100).default('') }), req.query); return searchTags(q.type, q.q); });
  app.get('/age-ratings', async (req) => { const q = parse(z.object({ kind: Kind, country: z.string().regex(/^[A-Z]{2}$/) }), req.query); return ageRatings(q.kind, q.country); });
  app.get('/streaming', async (req) => choices(parse(z.object({ country: z.string().regex(/^[A-Z]{2}$/) }), req.query).country));

  /** Rows for tracking: what was searched for or, before anything is typed, what is most likely. Shows come with the episode that is up next. */
  app.get('/track', async (req) => {
    const uid = req.user!.id;
    const { q } = parse(z.object({ q: z.string().max(200).default('') }), req.query);
    const found = q.trim().length > 1 ? await searchBest(q, undefined, 8, uid) : [...underway(uid).slice(0, 4).map((s) => getTitle(s.title_id)), ...maybeSeen(uid, 4)];
    return decorate(uid, found).map((t) => (t.kind === 'movie' ? t : { ...t, ...upNext(uid, t.id) }));
  });
  /** One tap: a movie, or the next episode of a show, was watched just now. */
  app.post('/titles/:id/track', async (req) => {
    const uid = req.user!.id, t = getTitle(idOf(req.params));
    if (t.kind === 'show' && !track.nextEpisode(uid, t.id)) {
      // Nobody opened this show before, or a new episode came out since.
      const old = !t.meta_refreshed_at || Date.now() - Date.parse(t.meta_refreshed_at) > 3600_000;
      if (old) await refreshShowOnce(t).catch(() => {});
      if (!get('SELECT 1 FROM episodes WHERE title_id = ?', t.id)) throw new AppError(409, `The episodes of ${t.title} could not be loaded. ${refreshState(t.id).problem ?? 'No source knows them yet.'}`);
    }
    const { playId, episode } = track.trackNext(uid, t.id);
    return { playId, episode: episode && track.publicEpisode(episode), ...(t.kind === 'show' ? upNext(uid, t.id) : {}) };
  });
  app.patch('/plays/:id', async (req) => {
    track.movePlay(req.user!.id, idOf(req.params), parse(z.object({ watchedAt: z.iso.datetime({ offset: true }) }), req.body).watchedAt);
    return { ok: true };
  });

  app.get('/home', async (req) => {
    const uid = req.user!.id;
    const { current, total } = inProgress(uid);
    const ready = catalogReady(), choosing = ready && keepFresh(uid);
    const sources: [string, (Title & { reason?: string })[]][] = [
      ['show', suggested(uid, 'show', SIZE.show)], ['movie', suggested(uid, 'movie', SIZE.movie)], ['seen', maybeSeen(uid, SIZE.seen).map((t) => ({ ...t, reason: 'Seen it? Track it' }))],
    ];
    return {
      next: current.map((s) => ({ title: decorate(uid, [getTitle(s.title_id)])[0], episode: track.publicEpisode(s.episode), strip: track.episodeStrip(uid, s.title_id), aired: s.aired, watched: s.watched })),
      waiting: total, picks: mix(uid, sources), choosing, catalogReady: ready, started: !!get('SELECT 1 FROM plays WHERE user_id = ?', uid),
    };
  });
  app.get('/calendar', async (req) => {
    return track.upcoming(req.user!.id, 30).map((e) => ({ ...track.publicEpisode(e), titleId: e.title_id, show: e.show }));
  });

  app.get('/statistics', async (req) => {
    const zone = z.string().max(60).refine((v) => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return true; } catch { return false; } }, 'Unknown time zone');
    const q = parse(z.object({ year: z.coerce.number().int().min(1900).max(2200).optional(), zone: zone.default('UTC') }), req.query);
    return statistics(req.user!.id, q.zone, q.year);
  });

  app.get('/library/shows', async (req) => {
    const uid = req.user!.id;
    const rows = track.showProgress(uid);
    const titles = new Map(decorate(uid, rows.map((r) => getTitle(r.title_id)).slice(0, 20_000)).map((t) => [t.id, t]));
    return rows.map((r) => ({
      ...titles.get(r.title_id)!, aired: r.aired, watchedCount: r.watched, lastWatched: r.last,
      state: r.dropped_at ? 'dropped' : r.watched < r.aired ? 'watching' : r.status === 'ended' ? 'finished' : 'caught-up',
    }));
  });
  app.get('/library/movies', async (req) => {
    const { page, size } = parse(Page, req.query);
    const uid = req.user!.id;
    return {
      total: get<{ n: number }>("SELECT count(DISTINCT p.title_id) n FROM plays p JOIN titles t ON t.id = p.title_id WHERE p.user_id = ? AND t.kind = 'movie'", uid)!.n,
      items: decorate(uid, all<Title>("SELECT t.* FROM titles t JOIN (SELECT title_id, max(watched_at) w FROM plays WHERE user_id = ? GROUP BY title_id) p ON p.title_id = t.id WHERE t.kind = 'movie' ORDER BY p.w DESC LIMIT ? OFFSET ?", uid, size, (page - 1) * size)),
    };
  });
  app.get('/library/watchlist', async (req) => decorate(req.user!.id, all<Title>('SELECT t.* FROM user_titles u JOIN titles t ON t.id = u.title_id WHERE u.user_id = ? AND u.watchlisted_at IS NOT NULL ORDER BY u.watchlisted_at DESC LIMIT 5000', req.user!.id)));
  app.get('/library/history', async (req) => {
    const { page, size } = parse(Page, req.query);
    return {
      total: get<{ n: number }>('SELECT count(*) n FROM plays WHERE user_id = ?', req.user!.id)!.n,
      items: all('SELECT p.id, p.watched_at watchedAt, p.source, t.id titleId, t.title, t.kind, t.year, e.season, e.number, e.name FROM plays p JOIN titles t ON t.id = p.title_id LEFT JOIN episodes e ON e.id = p.episode_id WHERE p.user_id = ? ORDER BY p.watched_at DESC, p.id DESC LIMIT ? OFFSET ?', req.user!.id, size, (page - 1) * size),
    };
  });

  app.get('/titles/:id', async (req) => {
    const uid = req.user!.id;
    let t = getTitle(idOf(req.params));
    const empty = t.kind === 'show' && !get('SELECT 1 FROM episodes WHERE title_id = ?', t.id);
    // A show without episodes may have met a source that was down, so it is not left alone for a week.
    const stale = !t.meta_refreshed_at || Date.now() - Date.parse(t.meta_refreshed_at) > (empty ? 600_000 : 7 * 86400_000);
    if (stale && (t.kind === 'show' || canDescribeMovies())) {
      const work = (t.kind === 'show' ? refreshShowOnce(t) : refreshMovieOnce(t)).catch(() => {});
      // Wait a moment for a first visit. A slow source must not hold up the page, which asks again while `refreshing` is true.
      await Promise.race([work, new Promise((r) => setTimeout(r, t.meta_refreshed_at ? 0 : 4000))]);
      t = getTitle(t.id);
    }
    const episodes = t.kind === 'show' ? all<track.Episode & { last: string | null }>('SELECT e.*, (SELECT max(watched_at) FROM plays p WHERE p.user_id = ? AND p.title_id = e.title_id AND p.episode_id = e.id) last FROM episodes e WHERE e.title_id = ? ORDER BY e.season, e.number', uid, t.id) : [];
    return {
      ...publicTitle(t), ...refreshState(t.id), next: t.kind === 'show' ? upNext(uid, t.id).next : null, state: track.userState(uid, t.id),
      episodes: episodes.map((e) => ({ ...track.publicEpisode(e), watchedAt: e.last })),
      plays: all('SELECT id, watched_at watchedAt, source FROM plays WHERE user_id = ? AND title_id = ? AND episode_id IS NULL ORDER BY watched_at DESC', uid, t.id),
      library: all('SELECT i.id, i.name, l.has_file hasFile, l.monitored FROM arr_library l JOIN arr_instances i ON i.id = l.instance_id WHERE l.title_id = ?', t.id),
      plex: plexLink(t.id, req.user!),
      lists: all('SELECT l.id, l.name FROM list_items li JOIN lists l ON l.id = li.list_id WHERE li.title_id = ? AND (l.user_id = ? OR l.shared = 1) ORDER BY l.name', t.id, uid),
    };
  });
  // Separate from the title itself, so a slow source never holds up the page.
  app.get('/titles/:id/details', async (req) => details(getTitle(idOf(req.params))));
  app.get('/cast/:name', { config: { rateLimit: false } }, async (req, reply) => {
    const { name } = parse(z.object({ name: z.string().regex(PHOTO) }), req.params);
    const file = await castPhoto(name);
    if (!file) return reply.code(204).header('Cache-Control', 'private, max-age=600').send();
    return reply.header('Cache-Control', 'private, max-age=604800').type(file.endsWith('png') ? 'image/png' : file.endsWith('webp') ? 'image/webp' : 'image/jpeg').send(fs.createReadStream(file));
  });
  app.get('/titles/:id/poster', { config: { rateLimit: false } }, async (req, reply) => {
    const file = await poster(getTitle(idOf(req.params)));
    // Empty, not an error: many titles have no poster, and the interface draws its own cover for them.
    if (!file) return reply.code(204).header('Cache-Control', 'private, max-age=600').send();
    return reply.header('Cache-Control', 'private, max-age=604800').type(file.endsWith('png') ? 'image/png' : file.endsWith('webp') ? 'image/webp' : 'image/jpeg').send(fs.createReadStream(file));
  });
  app.post('/titles/:id/refresh', async (req) => {
    const t = getTitle(idOf(req.params));
    if (t.kind === 'show') return { source: await refreshShowOnce(t) };
    if (!canDescribeMovies()) throw new AppError(400, 'Movie details come from TMDB or Radarr. Add a TMDB key or connect Radarr in Settings.');
    await refreshMovie(t);
    return { source: getTitle(t.id).meta_source };
  });
  app.put('/titles/:id/state', async (req) => {
    const t = getTitle(idOf(req.params));
    const b = parse(z.object({ watchlist: z.boolean(), followed: z.boolean(), dropped: z.boolean(), rating: z.number().int().min(1).max(10).nullable() }).partial(), req.body);
    tx(() => track.setState(req.user!.id, t.id, b));
    return track.userState(req.user!.id, t.id);
  });
  app.put('/titles/:id/rejected', async (req) => { reject(req.user!.id, getTitle(idOf(req.params)).id, parse(z.object({ rejected: z.boolean() }), req.body).rejected); return { ok: true }; });
  app.post('/titles/:id/plays', async (req) => {
    const t = getTitle(idOf(req.params));
    const b = parse(z.object({ watchedAt: z.iso.datetime({ offset: true }).optional() }), req.body);
    track.markMovie(req.user!.id, t.id, b.watchedAt ?? now());
    return track.userState(req.user!.id, t.id);
  });
  app.delete('/titles/:id/plays', async (req) => {
    track.removePlays(req.user!.id, 'title_id', idOf(req.params));
    return track.userState(req.user!.id, idOf(req.params));
  });
  app.delete('/plays/:id', async (req) => {
    if (!track.removePlays(req.user!.id, 'id', idOf(req.params))) throw new AppError(404, 'That entry does not exist');
    return { ok: true };
  });
  const Ids = z.array(z.number().int().positive()).min(1).max(5000);
  app.post('/plays/remove', async (req) => { const { ids } = parse(z.object({ ids: Ids }), req.body); return { removed: tx(() => ids.reduce((n, id) => n + track.removePlays(req.user!.id, 'id', id), 0)) }; });
  app.post('/plays/restore', async (req) => ({ restored: track.restorePlays(req.user!.id, parse(z.object({ ids: Ids }), req.body).ids) }));
  app.post('/episodes/watch', async (req) => {
    const b = parse(z.object({ ids: Ids, watchedAt: When }), req.body);
    return { changed: track.watchEpisodes(req.user!.id, b.ids, b.watchedAt ?? now()) };
  });
  app.post('/episodes/unwatch', async (req) => ({ changed: track.unwatchEpisodes(req.user!.id, parse(z.object({ ids: Ids }), req.body).ids) }));

  app.post('/titles/:id/send', { preHandler: requireAdmin }, async (req) => {
    const t = getTitle(idOf(req.params));
    const i = getInstance(parse(z.object({ instanceId: z.number().int() }), req.body).instanceId);
    if (kindOf(i) !== t.kind) throw new AppError(400, `${i.name} does not handle ${t.kind}s`);
    await addToInstance(i, t);
    recordPush(i.id, t.id, null, null);
    await pullLibrary(i);
    return { ok: true };
  });

  /** For Tautulli, Jellyfin, Emby, Home Assistant or a script: anything that can send JSON with an API key. */
  app.post('/scrobble', async (req) => {
    const id = z.union([z.string(), z.number()]).nullish();
    const b = parse(z.object({
      type: z.enum(['movie', 'episode']), title: z.string().max(500).optional(), year: z.coerce.number().int().optional(), imdb: z.string().nullish(), tmdb: id, tvdb: id,
      season: z.coerce.number().int().min(0).optional(), episode: z.coerce.number().int().min(0).optional(), watchedAt: z.iso.datetime({ offset: true }).optional(),
    }), req.body);
    if (b.type === 'episode' && (b.season === undefined || b.episode === undefined)) throw new AppError(400, 'Episodes need a season and an episode number');
    const recorded = tx(() => {
      const t = resolveTitle({ kind: b.type === 'movie' ? 'movie' : 'show', ids: { imdb: b.imdb, tmdb: Number(b.tmdb), tvdb: Number(b.tvdb) }, title: b.title, year: b.year });
      if (!t) throw new AppError(404, 'No title matches. Send an IMDb, TMDB or TVDB ID, or an exact title and year. For episodes, use the IDs of the show.');
      return { titleId: t.id, recorded: track.addPlay({ userId: req.user!.id, titleId: t.id, episodeId: b.type === 'episode' ? ensureEpisode(t.id, b.season!, b.episode!) : null, at: b.watchedAt ?? now(), source: 'api' }) };
    });
    return recorded;
  });
}

let cached: { at: number; value: unknown } | undefined;
function facets() {
  if (cached && Date.now() - cached.at < 3600_000) return cached.value;
  const tally = (col: string) => {
    const n = new Map<string, number>();
    for (const r of all<{ v: string; c: number }>(`SELECT ${col} v, count(*) c FROM titles WHERE votes >= 500 AND ${col} <> '' GROUP BY ${col}`)) for (const x of r.v.split('|')) if (x) n.set(x, (n.get(x) ?? 0) + r.c);
    return [...n].sort((a, b) => b[1] - a[1]).map(([x]) => x);
  };
  const value = { genres: tally('genres').sort(), languages: tally('languages'), countries: tally('countries') };
  if (value.genres.length) cached = { at: Date.now(), value };
  return value;
}
