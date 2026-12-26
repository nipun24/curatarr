import { instances, lookup } from './arr.ts';
import { get, run } from './db.ts';
import { certificates } from './facts.ts';
import { jellyfinCritics, jellyfinKey } from './jellyfin.ts';
import { errText, log } from './log.ts';
import { plex, plexKey } from './plex.ts';
import { describe, hasTmdb, tmdb } from './sources.ts';
import type { Title } from './titles.ts';

/** Out of a hundred. TMDB's own score is out of ten. */
interface Scores { tomatoes?: number; metacritic?: number }
interface About {
  tagline: string | null; released: string | null; tmdbRating: number | null; tmdbVotes: number;
  directors: string[]; creators: string[]; writers: string[]; companies: string[]; trailer: string | null; backdrop: string | null;
  /** Age rating by country. */
  certificates: Record<string, string>;
  cast: { name: string; role: string | null; photo: string | null }[];
}
/** `problem`: why TMDB could not be read last time. */
interface Details { about?: About; radarr?: Scores; plex?: Scores; jellyfin?: Scores; problem?: string }

const DAY = 86400_000, KEEP = 7 * DAY, RETRY = 15_000;
const names = (xs: any[] | undefined, n = 3): string[] => [...new Set((xs ?? []).map((x) => x.name as string).filter(Boolean))].slice(0, n);
export const PHOTO = /^[\w-]{5,80}\.(jpg|png)$/;
const picture = (path?: string | null) => { const name = path?.replace(/^\//, ''); return name && PHOTO.test(name) ? name : null; };

async function fromTmdb(t: Title): Promise<About | undefined> {
  // An ID that TMDB has not confirmed yet could belong to another title.
  if (!get<{ at: string | null }>('SELECT tmdb_synced_at at FROM titles WHERE id = ?', t.id)?.at) {
    await describe(t);
    t = get<Title>('SELECT * FROM titles WHERE id = ?', t.id) ?? t;
  }
  if (!t.tmdb_id) return undefined;
  const movie = t.kind === 'movie';
  const r = await tmdb(movie ? `/movie/${t.tmdb_id}?append_to_response=credits,release_dates,videos` : `/tv/${t.tmdb_id}?append_to_response=aggregate_credits,content_ratings,videos`);
  const credits = (movie ? r.credits : r.aggregate_credits) ?? {};
  const videos = ((r.videos?.results ?? []) as any[]).filter((v) => v.site === 'YouTube' && v.type === 'Trailer' && /^[\w-]{5,20}$/.test(v.key));
  return {
    tagline: r.tagline || null, released: (movie ? r.release_date : r.first_air_date) || null, tmdbRating: r.vote_count ? r.vote_average : null, tmdbVotes: r.vote_count ?? 0,
    directors: movie ? names(credits.crew?.filter((c: any) => c.job === 'Director')) : [], creators: names(r.created_by),
    writers: movie ? names(credits.crew?.filter((c: any) => ['Screenplay', 'Writer', 'Story'].includes(c.job))) : [],
    companies: names(movie ? r.production_companies : r.networks), certificates: certificates(r, movie),
    trailer: (videos.find((v) => v.official) ?? videos[0])?.key ?? null, backdrop: picture(r.backdrop_path),
    cast: (credits.cast ?? []).slice(0, 15).map((c: any) => ({ name: c.name, role: (movie ? c.character : c.roles?.[0]?.character) || null, photo: picture(c.profile_path) })),
  };
}

const percent = (v: unknown) => { const n = Math.round(Number(v)); return n > 0 && n <= 100 ? n : undefined; };

/** Radarr's own service carries Rotten Tomatoes and Metacritic, for any film. */
async function fromRadarr(t: Title): Promise<Scores | undefined> {
  const r = (await lookup(instances('movie')[0]!, t, 6000))?.ratings;
  return r && { tomatoes: percent(r.rottenTomatoes?.value), metacritic: percent(r.metacritic?.value) };
}

/** Plex gives scores out of ten, and names the service in the picture that goes with them. */
function plexScores(m: any): Scores {
  const list: { image?: string; value?: number; type?: string }[] = [...(m?.Rating ?? []), { image: m?.ratingImage, value: m?.rating, type: 'critic' }];
  return { tomatoes: percent(Number(list.find((x) => x.type === 'critic' && x.image?.startsWith('rottentomatoes:') && x.value)?.value) * 10) };
}

/** A title's artwork, as far as it is known. If nobody has read this title yet, that starts now, and the artwork is there next time. */
export function backdrop(t: Title): string | null {
  const have = get<{ name: string | null }>("SELECT json_extract(data, '$.about.backdrop') name FROM title_details WHERE title_id = ?", t.id);
  if (!have && hasTmdb()) void details(t).catch((e) => log.debug('No artwork', { title: t.title, error: errText(e) }));
  return have?.name ?? null;
}

const inflight = new Map<number, Promise<void>>();
export const detailsBusy = () => inflight.size > 0;

/** Cast, crew and scores. Fetched when somebody opens a title, and kept so that they stay if a source goes away. */
export async function details(t: Title) {
  const key = plexKey(t.id), item = jellyfinKey(t.id);
  const parts: [keyof Details, () => Promise<any>][] = [];
  if (hasTmdb()) parts.push(['about', () => fromTmdb(t)]);
  if (t.kind === 'movie' && instances('movie').length) parts.push(['radarr', () => fromRadarr(t)]);
  if (key) parts.push(['plex', async () => plexScores((await plex<{ Metadata?: any[] }>(`/library/metadata/${encodeURIComponent(key)}`, undefined, 6000)).Metadata?.[0])]);
  if (item) parts.push(['jellyfin', async () => ({ tomatoes: percent(await jellyfinCritics(item)) })]);
  const current = () => get<Title>('SELECT * FROM titles WHERE id = ?', t.id) ?? t;
  // With the TMDB ID in it, details are fetched again as soon as a title gets an ID or a different one.
  const sources = () => `${parts.map(([n]) => n).join(',')}:${current().tmdb_id ?? ''}`;
  const read = () => get<{ data: string; sources: string; fetched_at: string }>('SELECT * FROM title_details WHERE title_id = ?', t.id);
  const have = read();
  if (parts.length && (!have || have.sources !== sources() || Date.now() - Date.parse(have.fetched_at) > KEEP)) {
    let work = inflight.get(t.id);
    if (!work) {
      work = (async () => {
        const d: Details = have ? JSON.parse(have.data) : {};
        delete d.problem;
        let failed = false;
        const load = async ([name, fetch]: (typeof parts)[number]) => {
          try { d[name] = await fetch(); } catch (e) {
            failed = true;
            if (name === 'about') d.problem = errText(e);
            log.warn('Could not fetch details', { title: t.title, source: name === 'about' ? 'tmdb' : name, error: errText(e) });
          }
        };
        await Promise.all(parts.map(load));
        // Radarr may have supplied the ID that TMDB could not find by itself.
        if (hasTmdb() && !d.about && !d.problem && current().tmdb_id) await load(['about', () => fromTmdb(current())]);
        // After a failure, what was there stays and the next request tries again. An empty answer is worth another look tomorrow.
        const age = failed ? KEEP - RETRY : hasTmdb() && !d.about ? KEEP - DAY : 0;
        run('INSERT INTO title_details SELECT id, ?, ?, ? FROM titles WHERE id = ? ON CONFLICT DO UPDATE SET data = excluded.data, sources = excluded.sources, fetched_at = excluded.fetched_at', JSON.stringify(d), sources(), new Date(Date.now() - age).toISOString(), t.id);
        run('DELETE FROM title_details WHERE fetched_at < ?', new Date(Date.now() - 150 * DAY).toISOString()); // TMDB's terms allow copies for six months
      })().finally(() => inflight.delete(t.id));
      inflight.set(t.id, work);
    }
    await work;
  }
  const d: Details = JSON.parse(read()?.data ?? '{}');
  const pick = (k: keyof Scores) => d.plex?.[k] ?? d.radarr?.[k] ?? d.jellyfin?.[k] ?? null;
  return { ...d.about, problem: (hasTmdb() && !d.about && d.problem) || null, scores: { tomatoes: pick('tomatoes'), metacritic: pick('metacritic') } };
}
