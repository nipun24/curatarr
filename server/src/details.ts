import { instances, lookup } from './arr.ts';
import { get, now, run } from './db.ts';
import { errText, log } from './log.ts';
import { plex, plexKey } from './plex.ts';
import { describe, hasTmdb, tmdb } from './sources.ts';
import type { Title } from './titles.ts';

/** Percentages, except TMDB's score, which is out of ten. */
export interface Scores { tomatoes?: number; tomatoesAudience?: number; metacritic?: number }
interface About {
  tagline: string | null; released: string | null; tmdbRating: number | null; tmdbVotes: number;
  directors: string[]; creators: string[]; writers: string[]; companies: string[]; trailer: string | null;
  /** Age rating by country. */
  certificates: Record<string, string>;
  cast: { name: string; role: string | null; photo: string | null }[];
}
interface Details { about?: About; radarr?: Scores; plex?: Scores }

const DAY = 86400_000, KEEP = 7 * DAY;
const names = (xs: any[] | undefined, n = 3): string[] => [...new Set((xs ?? []).map((x) => x.name as string).filter(Boolean))].slice(0, n);
export const PHOTO = /^[\w-]{5,80}\.(jpg|png)$/;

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
  const certificates: Record<string, string> = {};
  for (const x of (movie ? r.release_dates : r.content_ratings)?.results ?? []) {
    const c = movie ? x.release_dates?.find((d: any) => d.certification)?.certification : x.rating;
    if (c) certificates[x.iso_3166_1] = c;
  }
  const videos = ((r.videos?.results ?? []) as any[]).filter((v) => v.site === 'YouTube' && v.type === 'Trailer' && /^[\w-]{5,20}$/.test(v.key));
  return {
    tagline: r.tagline || null, released: (movie ? r.release_date : r.first_air_date) || null, tmdbRating: r.vote_count ? r.vote_average : null, tmdbVotes: r.vote_count ?? 0,
    directors: movie ? names(credits.crew?.filter((c: any) => c.job === 'Director')) : [], creators: names(r.created_by),
    writers: movie ? names(credits.crew?.filter((c: any) => ['Screenplay', 'Writer', 'Story'].includes(c.job))) : [],
    companies: names(movie ? r.production_companies : r.networks), certificates,
    trailer: (videos.find((v) => v.official) ?? videos[0])?.key ?? null,
    cast: (credits.cast ?? []).slice(0, 15).map((c: any) => {
      const photo = c.profile_path?.replace(/^\//, '');
      return { name: c.name, role: (movie ? c.character : c.roles?.[0]?.character) || null, photo: photo && PHOTO.test(photo) ? photo : null };
    }),
  };
}

const percent = (v: unknown) => { const n = Math.round(Number(v)); return n > 0 && n <= 100 ? n : undefined; };

/** Radarr's own service carries Rotten Tomatoes and Metacritic, for any film. */
async function fromRadarr(t: Title): Promise<Scores | undefined> {
  const r = (await lookup(instances('movie')[0]!, t, 6000))?.ratings;
  return r && { tomatoes: percent(r.rottenTomatoes?.value), metacritic: percent(r.metacritic?.value) };
}

/** Plex gives scores out of ten, and names the service in the picture that goes with them. */
export function plexScores(m: any): Scores {
  const list: { image?: string; value?: number; type?: string }[] = [...(m?.Rating ?? []), { image: m?.ratingImage, value: m?.rating, type: 'critic' }, { image: m?.audienceRatingImage, value: m?.audienceRating, type: 'audience' }];
  const of = (type: string) => percent(Number(list.find((x) => x.type === type && x.image?.startsWith('rottentomatoes:') && x.value)?.value) * 10);
  return { tomatoes: of('critic'), tomatoesAudience: of('audience') };
}

const inflight = new Map<number, Promise<void>>();

/** Cast, crew and scores. Fetched when somebody opens a title, and kept so that they stay if a source goes away. */
export async function details(t: Title) {
  const key = plexKey(t.id);
  const parts: [keyof Details, () => Promise<any>][] = [];
  if (hasTmdb()) parts.push(['about', () => fromTmdb(t)]);
  if (t.kind === 'movie' && instances('movie').length) parts.push(['radarr', () => fromRadarr(t)]);
  if (key) parts.push(['plex', async () => plexScores((await plex<{ Metadata?: any[] }>(`/library/metadata/${encodeURIComponent(key)}`, undefined, 6000)).Metadata?.[0])]);
  const sources = parts.map(([n]) => n).join(',');
  const read = () => get<{ data: string; sources: string; fetched_at: string }>('SELECT * FROM title_details WHERE title_id = ?', t.id);
  const have = read();
  if (parts.length && (!have || have.sources !== sources || Date.now() - Date.parse(have.fetched_at) > KEEP)) {
    let work = inflight.get(t.id);
    if (!work) {
      work = (async () => {
        const d: Details = have ? JSON.parse(have.data) : {};
        let failed = false;
        await Promise.all(parts.map(async ([name, fetch]) => {
          try { d[name] = await fetch(); } catch (e) { failed = true; log.debug('No details', { title: t.title, source: name, error: errText(e) }); }
        }));
        // After a failure, what was there stays, and the next visit after an hour tries again.
        const at = failed ? new Date(Date.now() - KEEP + 3600_000).toISOString() : now();
        run('INSERT INTO title_details SELECT id, ?, ?, ? FROM titles WHERE id = ? ON CONFLICT DO UPDATE SET data = excluded.data, sources = excluded.sources, fetched_at = excluded.fetched_at', JSON.stringify(d), sources, at, t.id);
        run('DELETE FROM title_details WHERE fetched_at < ?', new Date(Date.now() - 150 * DAY).toISOString()); // TMDB's terms allow copies for six months
      })().finally(() => inflight.delete(t.id));
      inflight.set(t.id, work);
    }
    await work;
  }
  const d: Details = JSON.parse(read()?.data ?? '{}');
  const pick = (k: keyof Scores) => d.plex?.[k] ?? d.radarr?.[k] ?? null;
  return { ...d.about, scores: { tomatoes: pick('tomatoes'), tomatoesAudience: pick('tomatoesAudience'), metacritic: pick('metacritic') } };
}
