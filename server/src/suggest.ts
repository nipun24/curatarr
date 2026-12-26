import { all, get, now, run, tx } from './db.ts';
import { enqueue, type JobContext } from './jobs.ts';
import { errText, log } from './log.ts';
import { hasTmdb, tmdb } from './sources.ts';
import { matchTitle, type Kind, type Title } from './titles.ts';
import { showProgress } from './tracking.ts';

/**
 * Suggestions, made from what somebody watches. Most people never rate anything, so everything here works from viewings alone:
 * whether a show was finished, how fast, whether something was watched again, and what was left early. A rating only sharpens that.
 * History and ratings stay on this server. TMDB is only asked which titles go with a title.
 */
const DAY = 86400_000, HOUR = 3600_000;
const ENOUGH = 5; // liked titles before anything is suggested
const SEEDS = 60; // favourites of each kind that lead to others
const LOOKUPS = 40; // questions to TMDB for one person in one run
const KEEP = 7 * DAY; // how long an answer from TMDB is used
const TYPES: Record<Kind, string[]> = { movie: ['movie', 'tvMovie'], show: ['tvSeries', 'tvMiniSeries'] };
/** `because:12` holds what goes with title 12. A title can be on several shelves; Home shows it once. */
type Shelf = 'show' | 'movie' | 'short' | 'server' | 'gem' | 'seen' | `because:${number}`;
const SIZE = { show: 36, movie: 48, short: 36, server: 36, gem: 24, seen: 24, because: 18 };
const SHORT = 100; // minutes
const IGNORED = 5; // days on screen without anything done about it
const REST = 28; // days it then stays away
const ROW = 18; // titles in one row on Home
const FEW = 4; // fewer do not make a row
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const split = (s: string) => s.split('|').filter(Boolean);

// ---- What somebody thinks of the titles they watched ----
/** `liked` runs from -1 to 1. `weight` is the same, with less for what was watched long ago. */
interface Opinion { title: Title; liked: number; weight: number; why: string }
interface Viewing { plays: number; episodes: number; first: string; last: string }

/** How a show went, judged by the viewings alone. */
export function showLiked(s: { watched: number; aired: number; plays: number; first: string; last: string }, at = Date.now()): number {
  if (!s.watched) return 0;
  const part = s.aired ? Math.min(1, s.watched / s.aired) : 0, idle = (at - Date.parse(s.last)) / DAY;
  if (part < 0.35 && s.watched <= 3 && idle > 90) return -0.3; // tried, and left alone since
  let v = part >= 0.9 ? 0.85 : 0.25 + 0.4 * part + 0.2 * Math.min(1, s.watched / 20);
  const span = (Date.parse(s.last) - Date.parse(s.first)) / DAY;
  // Many episodes in few days. Episodes marked in one go share a moment and say nothing about speed.
  if (s.watched >= 5 && span >= 1 && span / s.watched <= 2) v += 0.1;
  if (s.plays >= s.watched * 1.3) v += 0.15; // watched again
  return Math.min(1, v);
}
/** People use the scale differently, so a rating counts against their own average once there are enough of them. */
const ratedLiked = (rating: number, mean: number) => clamp((rating + (6.8 - mean) - 5.6) / 3, -1, 1);

export function opinions(uid: number): Opinion[] {
  const at = Date.now();
  const seen = new Map(all<Viewing & { title_id: number }>('SELECT title_id, count(*) plays, count(DISTINCT episode_id) episodes, min(watched_at) first, max(watched_at) last FROM plays WHERE user_id = ? GROUP BY title_id', uid).map((r) => [r.title_id, r]));
  const marks = new Map(all<{ title_id: number; rating: number | null; rated_at: string | null; dropped_at: string | null; watchlisted_at: string | null }>('SELECT * FROM user_titles WHERE user_id = ?', uid).map((r) => [r.title_id, r]));
  const rejected = new Set(all<{ title_id: number }>('SELECT title_id FROM rejected_titles WHERE user_id = ?', uid).map((r) => r.title_id));
  const progress = new Map(showProgress(uid).map((r) => [r.title_id, r]));
  const ratings = [...marks.values()].flatMap((m) => (m.rating ? [m.rating] : []));
  const mean = ratings.length >= 10 ? ratings.reduce((a, b) => a + b, 0) / ratings.length : 6.8;
  const out: Opinion[] = [];
  for (const id of new Set([...seen.keys(), ...marks.keys(), ...rejected])) {
    const t = get<Title>('SELECT * FROM titles WHERE id = ?', id);
    if (!t) continue;
    const v = seen.get(id), m = marks.get(id), p = progress.get(id);
    let liked = 0, why = `Because you watched ${t.title}`;
    if (t.kind === 'show' && v) {
      liked = showLiked({ ...v, watched: p?.watched || v.episodes, aired: p?.aired ?? 0 }, at);
      why = p && p.aired > 0 && p.watched >= p.aired ? `Because you ${t.status === 'ended' ? 'finished' : 'keep up with'} ${t.title}` : `Because you watched ${t.title}`;
    } else if (v) liked = v.plays > 1 ? 0.8 : 0.45; // one viewing of a movie says a little, coming back says a lot
    else if (m?.watchlisted_at) liked = 0.2;
    if (m?.rating) { liked = 0.8 * ratedLiked(m.rating, mean) + 0.2 * liked; if (liked > 0.6) why = `Because you loved ${t.title}`; }
    if (m?.dropped_at) liked = Math.min(liked, -0.6);
    if (rejected.has(id)) liked = Math.min(liked, -0.3);
    if (!liked) continue;
    const when = v?.last ?? m?.rated_at ?? m?.watchlisted_at, age = when ? Math.max(0, at - Date.parse(when)) / DAY : 365;
    out.push({ title: t, liked, weight: liked * (0.45 + 0.55 * Math.exp(-age / 500)), why });
  }
  return out;
}

// ---- Taste: what somebody watches more, or less, than its share of well-known titles would suggest ----
type Trait = string;
const traits = (t: Pick<Title, 'genres' | 'languages' | 'year'>) => ({
  genres: split(t.genres).map((g) => `g:${g}`), languages: split(t.languages).map((l) => `l:${l}`), era: t.year ? [`y:${Math.floor(t.year / 10)}`] : [],
});
type Usual = Record<Kind, Map<Trait, number>>;
/** The share of well-known titles that have each trait. */
function usual(): Usual {
  const of = (kind: Kind) => {
    const rows = all<Title>('SELECT genres, languages, year FROM titles WHERE kind = ? ORDER BY votes DESC LIMIT 3000', kind), n = new Map<Trait, number>();
    for (const r of rows) for (const x of Object.values(traits(r)).flat()) n.set(x, (n.get(x) ?? 0) + 1 / rows.length);
    return n;
  };
  return { movie: of('movie'), show: of('show') };
}
function tasteOf(seen: Opinion[], base: Usual) {
  const side = (rows: Opinion[]) => {
    const got = new Map<Trait, number>(), total: Record<Kind, number> = { movie: 0, show: 0 };
    for (const o of rows) { const w = Math.abs(o.weight); total[o.title.kind] += w; for (const x of Object.values(traits(o.title)).flat()) got.set(x, (got.get(x) ?? 0) + w); }
    return (x: Trait) => Math.log(((got.get(x) ?? 0) + 1) / (total.movie * (base.movie.get(x) ?? 0) + total.show * (base.show.get(x) ?? 0) + 1));
  };
  const likes = side(seen.filter((o) => o.weight > 0)), dislikes = side(seen.filter((o) => o.weight < 0));
  const lift = (x: Trait) => clamp(likes(x) - 0.6 * Math.max(0, dislikes(x)), -1.5, 1.5);
  const mean = (xs: Trait[]) => (xs.length ? xs.reduce((a, x) => a + lift(x), 0) / xs.length : 0);
  return {
    fit: (t: Title) => { const f = traits(t); return clamp(mean(f.genres) + 0.5 * mean(f.languages) + 0.4 * mean(f.era), -1.5, 1.5); },
    /** The genre of this title that somebody watches most beyond its usual share. */
    genre: (t: Title) => split(t.genres).map((g) => [g, lift(`g:${g}`)] as const).filter(([, v]) => v > 0.15).sort((a, b) => b[1] - a[1])[0]?.[0],
  };
}

// ---- Titles that go with a title, from TMDB ----
const similarTo = (id: number) => get<{ data: string; fetched_at: string }>('SELECT data, fetched_at FROM similar_titles WHERE title_id = ?', id);
const similar = (id: number) => JSON.parse(similarTo(id)?.data ?? '[]') as number[];
const outdated = (t: Title) => { const have = similarTo(t.id); return !!t.tmdb_id && (!have || Date.now() - Date.parse(have.fetched_at) > KEEP); };
async function askSimilar({ id, kind, tmdb_id }: Title) {
  const save = (found?: number[]) => run(`INSERT INTO similar_titles VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET ${found ? 'data = excluded.data, ' : ''}fetched_at = excluded.fetched_at`, id, JSON.stringify(found ?? []), now());
  try {
    const r = await tmdb<{ results?: any[] }>(`/${kind === 'movie' ? 'movie' : 'tv'}/${tmdb_id}/recommendations`);
    save((r.results ?? []).map((x) => matchTitle({ kind, ids: { tmdb: x.id }, title: x.title ?? x.name, year: Number(String(x.release_date ?? x.first_air_date ?? '').slice(0, 4)) || undefined }).row?.id).filter((x): x is number => !!x && x !== id));
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
    save();
  }
}
async function learn(seeds: Opinion[], c?: Pick<JobContext, 'stopping'>) {
  if (!hasTmdb()) return;
  const queue = seeds.map((s) => s.title).filter(outdated).slice(0, LOOKUPS);
  let down = false;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let t = queue.shift(); t && !down && !c?.stopping(); t = queue.shift()) {
      try { await askSimilar(t); } catch (e) {
        down = true; // older answers and the catalogue still give suggestions
        log.warn('Could not ask TMDB for similar titles', { error: errText(e) });
      }
    }
  }));
}
/** Titles that go with this one, without those somebody dropped or turned down. An older answer is better than none. */
export async function moreLike(uid: number, t: Title, limit = 18): Promise<Title[]> {
  if (hasTmdb() && outdated(t)) await askSimilar(t).catch((e) => log.warn('Could not ask TMDB for similar titles', { title: t.title, error: errText(e) }));
  return all<Title>(`SELECT t.* FROM json_each((SELECT data FROM similar_titles WHERE title_id = @id)) j JOIN titles t ON t.id = j.value
    WHERE NOT EXISTS (SELECT 1 FROM rejected_titles r WHERE r.user_id = @uid AND r.title_id = t.id) AND NOT EXISTS (SELECT 1 FROM user_titles u WHERE u.user_id = @uid AND u.title_id = t.id AND u.dropped_at IS NOT NULL)
    ORDER BY j.key LIMIT @limit`, { id: t.id, uid, limit });
}

// ---- Choosing ----
interface Pick_ { title: Title; score: number; reason: string; seed?: number }
/** How good a title is, and a little for being well known: people more often enjoy what many others chose too. */
const worth = (t: Title) => clamp((t.weighted - 6.3) / 1.5, -1, 1.2) + clamp(0.4 * Math.log10((t.votes || 1) / 5000), -1, 0.6);

export function choose(uid: number, seen: Opinion[], base: Usual): Map<Shelf, Pick_[]> {
  const taste = tasteOf(seen, base), year = new Date().getUTCFullYear();
  const resting = all<{ id: number }>('SELECT title_id id FROM suggestion_views WHERE user_id = ? AND rest_until > ?', uid, now()).map((r) => r.id);
  // Anything somebody has an opinion on, or has put on a list of their own, is no discovery.
  const known = new Set(all<{ id: number }>('SELECT title_id id FROM plays WHERE user_id = ? UNION SELECT title_id FROM user_titles WHERE user_id = ? UNION SELECT title_id FROM rejected_titles WHERE user_id = ?', uid, uid, uid).map((r) => r.id).concat(resting));
  // A movie on the watchlist may have been seen meanwhile, so the "seen it?" shelf looks at those too. So does the one with what is on the server.
  const handled = new Set(all<{ id: number }>('SELECT title_id id FROM plays WHERE user_id = ? UNION SELECT title_id FROM user_titles WHERE user_id = ? AND (dropped_at IS NOT NULL OR rating IS NOT NULL) UNION SELECT title_id FROM rejected_titles WHERE user_id = ?', uid, uid, uid).map((r) => r.id).concat(resting));
  const fits = (t: Title | undefined, kind: Kind, votes: number, skip = known): t is Title => !!t && !skip.has(t.id) && t.kind === kind && TYPES[kind].includes(t.type) && t.votes >= votes && (t.rating ?? 0) >= 5.5 && !!t.year && t.year <= year;
  // What the favourites lead to, and which of them does so most.
  const from = new Map<number, { sum: number; best: number; by: Opinion }>(), seeds = [...seedsOf(seen, 'movie'), ...seedsOf(seen, 'show')];
  for (const s of seeds) {
    similar(s.title.id).forEach((id, i) => {
      const add = s.weight / (1 + i / 8), was = from.get(id);
      if (!was) from.set(id, { sum: add, best: add, by: s }); else { was.sum += add; if (add > was.best) { was.best = add; was.by = s; } }
    });
  }
  const rate = (t: Title): Pick_ => {
    const f = from.get(t.id), g = taste.genre(t);
    const score = 2 * (f ? 1 - Math.exp(-f.sum / 0.8) : 0) + taste.fit(t) + 0.8 * worth(t) + 0.1 * Math.random(); // a little chance, so the shelf is not the same every day
    return { title: t, score, seed: f?.by.title.id, reason: f ? f.by.why : g ? `You watch a lot of ${g}` : 'Highly rated' };
  };
  const isShort = (t: Title) => t.runtime !== null && t.runtime >= 40 && t.runtime < SHORT;
  const discover = (kind: Kind) => {
    const pool = new Map<number, Title>();
    for (const id of from.keys()) { const t = get<Title>('SELECT * FROM titles WHERE id = ?', id); if (fits(t, kind, 500)) pool.set(id, t); }
    const best = all<Title>('SELECT * FROM titles WHERE kind = ? AND votes >= 5000 ORDER BY weighted DESC LIMIT 3000', kind).filter((t) => fits(t, kind, 5000))
      .map((t) => ({ t, v: taste.fit(t) + worth(t) })).sort((a, b) => b.v - a.v).map(({ t }) => t);
    for (const t of [...best.slice(0, 150), ...(kind === 'movie' ? best.filter(isShort).slice(0, 80) : [])]) pool.set(t.id, t);
    return [...pool.values()].map(rate);
  };
  const out = new Map<Shelf, Pick_[]>(), movies = discover('movie');
  out.set('movie', varied(movies, SIZE.movie)).set('show', varied(discover('show'), SIZE.show)).set('short', varied(movies.filter((p) => isShort(p.title)), SIZE.short));

  // Two favourites with a row of their own: not the same two every day, and a movie and a show where possible.
  const rows = seeds.map((s) => ({ s, v: s.weight + 0.4 * Math.random() })).sort((a, b) => b.v - a.v).map(({ s }) => ({
    s, picks: similar(s.title.id).flatMap((id) => { const t = get<Title>('SELECT * FROM titles WHERE id = ?', id); return fits(t, s.title.kind, 500) ? [{ ...rate(t), reason: s.why }] : []; }),
  })).filter((r) => r.picks.length >= FEW);
  const first = rows[0], second = rows.find((r) => r.s.title.kind !== first!.s.title.kind) ?? rows[1];
  for (const r of [first, second]) if (r) out.set(`because:${r.s.title.id}`, r.picks.sort((a, b) => b.score - a.score).slice(0, SIZE.because));

  // Somebody chose to have these, so they need not be well known or well rated.
  const here = all<Title>(`SELECT * FROM titles WHERE id IN (${ON_SERVER})`).filter((t) => !handled.has(t.id));
  out.set('server', varied(here.map(rate), SIZE.server));

  // Good, close to this taste, and not yet found by many.
  const quiet = (['movie', 'show'] as const).flatMap((kind) => all<Title>('SELECT * FROM titles WHERE kind = ? AND votes BETWEEN 4000 AND 40000 ORDER BY weighted DESC LIMIT 3000', kind).filter((t) => fits(t, kind, 4000)));
  out.set('gem', varied(quiet.map(rate).filter((p) => taste.fit(p.title) > 0).map((p) => ({ ...p, score: p.score + 0.5 * clamp((p.title.weighted - 6.3) / 1.5, -1, 1.2) })), SIZE.gem));

  // Not a discovery but a memory aid: what is talked about, closest to this taste first.
  const talked = all<Title>("SELECT * FROM titles WHERE kind = 'movie' AND trend > 0 ORDER BY trend DESC LIMIT 400").filter((t) => fits(t, 'movie', 500, handled) && t.year! >= year - 2).slice(0, 80);
  return out.set('seen', talked.map((t, i): Pick_ => ({ title: t, score: 1.5 * (1 - i / talked.length) + taste.fit(t), reason: '' })).sort((a, b) => b.score - a.score).slice(0, SIZE.seen));
}
/** Titles with a file, as Sonarr, Radarr, Plex or Jellyfin tell. */
const ON_SERVER = 'SELECT title_id FROM arr_library WHERE has_file = 1 UNION SELECT title_id FROM plex_library UNION SELECT title_id FROM jellyfin_library';
/** Best first, but every pick makes the next one from the same favourite or main genre less likely. */
function varied(rows: Pick_[], size: number): Pick_[] {
  const left = rows.sort((a, b) => b.score - a.score).slice(0, 200), out: Pick_[] = [], seeds = new Map<number, number>(), genres = new Map<string, number>();
  const main = (p: Pick_) => p.title.genres.split('|')[1] ?? '';
  while (left.length && out.length < size) {
    let best = 0, top = -Infinity;
    left.forEach((p, i) => { const v = p.score - 0.4 * (p.seed ? seeds.get(p.seed) ?? 0 : 0) - 0.12 * (genres.get(main(p)) ?? 0); if (v > top) { top = v; best = i; } });
    const [p] = left.splice(best, 1) as [Pick_];
    out.push(p);
    if (p.seed) seeds.set(p.seed, (seeds.get(p.seed) ?? 0) + 1);
    genres.set(main(p), (genres.get(main(p)) ?? 0) + 1);
  }
  return out;
}
const seedsOf = (seen: Opinion[], kind: Kind) => seen.filter((o) => o.title.kind === kind && o.liked >= 0.4).sort((a, b) => b.weight - a.weight).slice(0, SEEDS);

// ---- Keeping them up to date ----
const wants = (uid: number) => !!get('SELECT 1 FROM users WHERE id = ? AND suggestions = 1 AND disabled = 0', uid);
/** Once a day, or an hour after the last time if something was watched since. Somebody new does not wait that long. */
function due(uid: number): boolean {
  const made = get<{ made_at: string }>('SELECT made_at FROM suggestion_runs WHERE user_id = ?', uid)?.made_at;
  if (!made) return true;
  const age = Date.now() - Date.parse(made);
  if (age > 20 * HOUR) return true;
  if (age < (get('SELECT 1 FROM suggestions WHERE user_id = ?', uid) ? HOUR : 60_000)) return false;
  return get<{ at: string | null }>('SELECT max(created_at) at FROM plays WHERE user_id = ?', uid)!.at! > made;
}
export async function suggestFor(uid: number, base = usual(), c?: Pick<JobContext, 'stopping'>) {
  const seen = opinions(uid), enough = seen.filter((o) => o.liked > 0).length >= ENOUGH;
  if (enough) await learn([...seedsOf(seen, 'show'), ...seedsOf(seen, 'movie')].sort((a, b) => b.weight - a.weight), c);
  const picks = enough ? choose(uid, seen, base) : new Map<Shelf, Pick_[]>();
  tx(() => {
    if (!wants(uid)) return; // turned off meanwhile
    run('DELETE FROM suggestions WHERE user_id = ?', uid);
    for (const [shelf, rows] of picks) rows.forEach((p, i) => run('INSERT INTO suggestions VALUES (?, ?, ?, ?, ?)', uid, shelf, p.title.id, i, p.reason));
    run('INSERT INTO suggestion_runs VALUES (?, ?) ON CONFLICT DO UPDATE SET made_at = excluded.made_at', uid, now());
    run('DELETE FROM suggestion_views WHERE user_id = ? AND last_day < ? AND coalesce(rest_until, \'\') < ?', uid, new Date(Date.now() - 60 * DAY).toISOString().slice(0, 10), now());
  });
  return (picks.get('show')?.length ?? 0) + (picks.get('movie')?.length ?? 0);
}
/** Makes everybody due, for when an administrator starts the job by hand. */
export const chooseAgain = () => run('DELETE FROM suggestion_runs');
export async function suggestAll(c: JobContext) {
  const users = all<{ id: number }>('SELECT id FROM users WHERE suggestions = 1 AND disabled = 0').filter((u) => due(u.id));
  if (!users.length) return { people: 0 };
  const base = usual();
  for (const [i, u] of users.entries()) {
    if (c.stopping()) throw new Error('Curatarr is stopping');
    c.progress('Choosing suggestions', i / users.length);
    await suggestFor(u.id, base, c);
    await new Promise((r) => setImmediate(r));
  }
  return { people: users.length };
}
/** Starts a run when this person's suggestions are due. True while somebody without any is waiting for the first ones. */
export function keepFresh(uid: number): boolean {
  if (!wants(uid) || !due(uid)) return false;
  enqueue('suggestions');
  return !get('SELECT 1 FROM suggestion_runs WHERE user_id = ?', uid);
}
/** What was chosen, without anything watched, dropped or turned down since. */
export const suggested = (uid: number, shelf: Shelf, limit = 100) => all<Title & { reason: string }>(
  `SELECT t.*, s.reason FROM suggestions s JOIN titles t ON t.id = s.title_id WHERE s.user_id = @uid AND s.shelf = @shelf
   AND NOT EXISTS (SELECT 1 FROM plays p WHERE p.user_id = @uid AND p.title_id = t.id) AND NOT EXISTS (SELECT 1 FROM rejected_titles r WHERE r.user_id = @uid AND r.title_id = t.id)
   AND NOT EXISTS (SELECT 1 FROM user_titles u WHERE u.user_id = @uid AND u.title_id = t.id AND (u.dropped_at IS NOT NULL OR u.rating IS NOT NULL)) ORDER BY s.position LIMIT @limit`, { uid, shelf, limit });

export const CHOICES = ['movie', 'show', 'short', 'server'] as const;
export type Choice = (typeof CHOICES)[number];
export interface Row { key: string; title: string; picks: (Title & { reason: string | null })[] }
/** Short rows that say why they are there. A title appears once, in the first row that has it. `memory`: movies somebody may have seen. */
export function rowsFor(uid: number, memory: Title[]): { rows: Row[]; choices: Choice[] } {
  const rows: Row[] = [], shown = new Set<number>();
  const add = (key: string, title: string, from: Row['picks'], few = FEW) => {
    const picks = from.filter((t) => !shown.has(t.id)).slice(0, ROW);
    if (picks.length < few) return;
    for (const t of picks) shown.add(t.id);
    rows.push({ key, title, picks });
  };
  const because = all<{ shelf: `because:${number}`; reason: string }>("SELECT shelf, min(reason) reason FROM suggestions WHERE user_id = ? AND shelf LIKE 'because:%' GROUP BY shelf ORDER BY shelf", uid);
  const movies = suggested(uid, 'movie'), shows = suggested(uid, 'show');
  const both = Array.from({ length: Math.max(movies.length, shows.length) }, (_, i) => [movies[i], shows[i]]).flat().filter((t) => !!t);
  if (because[0]) add(because[0].shelf, because[0].reason, suggested(uid, because[0].shelf));
  add('server', 'On your server, not watched yet', suggested(uid, 'server'), 1);
  if (because[1]) add(because[1].shelf, because[1].reason, suggested(uid, because[1].shelf));
  add('gem', 'Hidden gems', suggested(uid, 'gem')); // before the next one, which would take the best of them
  add('picked', 'Picked for you', both, 1);
  add('seen', 'Seen any of these?', memory.map((t) => ({ ...t, reason: null })), 1);
  return { rows, choices: CHOICES.filter((c) => suggested(uid, c, 1).length) };
}
/** Counts the days a suggestion was on screen. After a few without anything done about it, it rests, and may come back later. */
export function noteShown(uid: number, ids: number[]) {
  const today = now().slice(0, 10), until = new Date(Date.now() + REST * DAY).toISOString();
  tx(() => {
    for (const id of new Set(ids)) {
      run(`INSERT INTO suggestion_views (user_id, title_id, days, last_day) SELECT user_id, title_id, 1, @today FROM suggestions WHERE user_id = @uid AND title_id = @id LIMIT 1
        ON CONFLICT DO UPDATE SET days = days + 1, last_day = @today WHERE last_day <> @today`, { uid, id, today });
      run('UPDATE suggestion_views SET days = 0, rest_until = ? WHERE user_id = ? AND title_id = ? AND days >= ?', until, uid, id, IGNORED);
    }
  });
}

export function reject(uid: number, titleId: number, on: boolean) {
  if (on) run('INSERT INTO rejected_titles VALUES (?, ?, ?) ON CONFLICT DO NOTHING', uid, titleId, now());
  else run('DELETE FROM rejected_titles WHERE user_id = ? AND title_id = ?', uid, titleId);
}
export function setSuggestions(uid: number, on: boolean) {
  run('UPDATE users SET suggestions = ? WHERE id = ?', +on, uid);
  if (!on) for (const t of ['suggestions', 'suggestion_runs', 'suggestion_views']) run(`DELETE FROM ${t} WHERE user_id = ?`, uid);
}
export const suggestionState = (uid: number) => ({
  suggestions: !!get('SELECT 1 FROM users WHERE id = ? AND suggestions = 1', uid), rejected: get<{ n: number }>('SELECT count(*) n FROM rejected_titles WHERE user_id = ?', uid)!.n,
});
