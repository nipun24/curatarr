import { config } from './config.ts';
import { all, get, now, run, tx } from './db.ts';
import { countMissing, FACT_PARTS, missingFacts, readFacts, skipFacts, storeFacts, wantsFacts, type Facts } from './facts.ts';
import type { JobContext } from './jobs.ts';
import { HttpError, json } from './net.ts';
import { getSettings } from './settings.ts';
import { norm, type Ids, type Title, type TitleInput } from './titles.ts';

// ---- TMDB: IDs, posters, summaries, languages and countries ----
const TMDB_IMG = 'https://image.tmdb.org/t/p/w500';
export const tmdbPoster = (p?: string | null) => (p ? TMDB_IMG + p : null);
export const hasTmdb = () => !!getSettings('tmdb').apiKey;

/** TMDB allows about 40 requests a second. Everything shares one queue, which stays below that. */
let nextSlot = 0;
async function pace() {
  const at = Math.max(Date.now(), nextSlot);
  nextSlot = at + 35;
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
}
export async function tmdb<T = any>(p: string, key = getSettings('tmdb').apiKey): Promise<T> {
  await pace();
  const bearer = key.length > 40; // a read token, not an API key
  try {
    return await json<T>(`${config.tmdbUrl}${p}${bearer ? '' : `${p.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(key)}`}`, bearer ? { headers: { Authorization: `Bearer ${key}` } } : {});
  } catch (e) {
    throw e instanceof HttpError && e.status === 401 ? new HttpError(401, 'TMDB did not accept the key') : e;
  }
}
export const testTmdb = (key: string) => tmdb('/configuration', key);

async function unless404<T>(p: Promise<T>): Promise<T | undefined> {
  try { return await p; } catch (e) { if (e instanceof HttpError && e.status === 404) return undefined; throw e; }
}

interface Described { tmdb: number; imdb: string | null; tvdb: number | null; overview: string | null; poster: string | null; languages: string; countries: string; status: string | null; runtime: number | null; facts?: Facts }
const pack = (xs: (string | null | undefined)[]) => { const a = [...new Set(xs.filter((x): x is string => !!x))].sort(); return a.length ? `|${a.join('|')}|` : ''; };
const language = (l?: string) => (l === 'cn' ? 'zh' : l === 'xx' ? undefined : l); // TMDB's own codes for Cantonese and for no language

/** Finds a title on TMDB. A stored ID is only trusted while TMDB agrees that it belongs to the same IMDb title. */
async function lookUp(t: Title): Promise<Described | undefined> {
  const movie = t.kind === 'movie', more = wantsFacts(t);
  const parts = more ? FACT_PARTS[t.kind] : movie ? '' : 'external_ids';
  const byId = (id: number) => unless404(tmdb(`/${movie ? 'movie' : 'tv'}/${id}${parts && `?append_to_response=${parts}`}`));
  const imdbOf = (x: any): string | undefined => (movie ? x.imdb_id : x.external_ids?.imdb_id) || undefined;
  let r = t.tmdb_id ? await byId(t.tmdb_id) : undefined;
  if (r && t.imdb_id && imdbOf(r) && imdbOf(r) !== t.imdb_id) r = undefined;
  for (const [id, source] of [[t.imdb_id, 'imdb_id'], [movie ? null : t.tvdb_id, 'tvdb_id']] as const) {
    if (r || !id) continue;
    const hit = (await unless404(tmdb(`/find/${id}?external_source=${source}`)))?.[movie ? 'movie_results' : 'tv_results']?.[0];
    if (hit) r = await byId(hit.id);
  }
  if (!r) return undefined;
  const imdb = imdbOf(r);
  return {
    tmdb: r.id, imdb: imdb && /^tt\d+$/.test(imdb) ? imdb : null, tvdb: movie ? null : r.external_ids?.tvdb_id || null,
    overview: r.overview || null, poster: tmdbPoster(r.poster_path), languages: pack([language(r.original_language)]),
    countries: pack(r.origin_country?.length ? r.origin_country : (r.production_countries ?? []).map((c: any) => c.iso_3166_1)), status: movie ? null : r.status || null, runtime: r.runtime || null,
    facts: more ? readFacts(r, t.kind) : undefined,
  };
}
/** A TVDB ID is certain when the show is in Sonarr, when its episodes came from it, or when it is all that identifies the title. */
const CERTAIN = "(imdb_id IS NULL OR coalesce(meta_source, '') IN ('TVDB', 'Sonarr') OR EXISTS (SELECT 1 FROM arr_library a WHERE a.title_id = titles.id))";
interface Answer { found?: Described; tvdb: number | null }
async function ask(t: Title): Promise<Answer> {
  const found = await lookUp(t);
  let tvdb = found?.tvdb ?? null;
  // TMDB cannot vouch for the stored TVDB ID, so TVDB is asked. If it cannot answer now, the ID stays.
  if (t.kind === 'show' && !tvdb && t.tvdb_id && t.imdb_id && hasTvdb()) {
    try { tvdb = await tvdbIdOf(t.imdb_id) ?? null; } catch { tvdb = t.tvdb_id; }
  }
  return { found, tvdb };
}
/**
 * Saves what TMDB said, including that it knows nothing. IDs, languages and countries from before are not kept,
 * so after a check they all come from TMDB or TVDB. A wrong ID would send the wrong film to Radarr.
 */
function store(t: Title, { found: d, tvdb }: Answer) {
  run(`UPDATE titles SET tmdb_id = CASE WHEN @tmdb IS NULL AND imdb_id IS NULL THEN tmdb_id ELSE @tmdb END,
    tvdb_id = CASE WHEN kind = 'movie' OR EXISTS (SELECT 1 FROM arr_library a WHERE a.title_id = titles.id) THEN coalesce(tvdb_id, @tvdb) WHEN @tvdb IS NULL AND ${CERTAIN} THEN tvdb_id ELSE @tvdb END,
    imdb_id = coalesce(imdb_id, CASE WHEN NOT EXISTS (SELECT 1 FROM titles x WHERE x.imdb_id = @imdb) THEN @imdb END),
    overview = coalesce(@overview, overview), poster_url = coalesce(@poster, poster_url), runtime = coalesce(runtime, @runtime),
    languages = @languages, countries = @countries, tmdb_synced_at = @at,
    meta_source = CASE WHEN kind = 'movie' AND @tmdb IS NOT NULL THEN 'TMDB' ELSE meta_source END, meta_refreshed_at = CASE WHEN kind = 'movie' AND @tmdb IS NOT NULL THEN @at ELSE meta_refreshed_at END WHERE id = @id`,
    { tmdb: d?.tmdb ?? null, tvdb, imdb: d?.imdb ?? null, overview: d?.overview ?? null, poster: d?.poster ?? null, runtime: d?.runtime ?? null, languages: d?.languages ?? '', countries: d?.countries ?? '', at: now(), id: t.id });
  if (d?.facts || !d) storeFacts(t.id, d?.facts);
}
/** Fetches one title from TMDB and saves it. */
export async function describe(t: Title): Promise<Described | undefined> {
  const a = await ask(t);
  store(t, a);
  return a.found;
}

/**
 * Finds the IDs of something the catalogue could not place: by its TVDB ID, or by searching, which also knows other titles for the same film.
 * `sure` is false when only the name agrees. `dead` means the TVDB ID no longer exists: TVDB removes and merges entries, and old exports keep the old number.
 */
export async function identify(t: TitleInput): Promise<{ ids: Ids; sure: boolean; year?: number; dead?: boolean } | undefined> {
  const movie = t.kind === 'movie', kind = movie ? 'movie' : 'tv';
  const full = async (id: number, sure: boolean) => {
    const r = await unless404(tmdb(`/${kind}/${id}${movie ? '' : '?append_to_response=external_ids'}`));
    return r && { ids: { tmdb: id, imdb: (movie ? r.imdb_id : r.external_ids?.imdb_id) || null }, sure };
  };
  if (!movie && t.ids.tvdb) {
    const hit = hasTmdb() ? (await unless404(tmdb(`/find/${t.ids.tvdb}?external_source=tvdb_id`)))?.tv_results?.[0] : undefined;
    if (hit) return full(hit.id, true);
    if (!hasTvdb()) return undefined;
    const s = (await unless404(tvdb(`/series/${t.ids.tvdb}/extended?short=true`)))?.data;
    if (!s) return { ids: {}, ...(await identify({ ...t, ids: {} })), sure: false, dead: true };
    const imdb = s?.remoteIds?.find((x: any) => x.sourceName === 'IMDB' && /^tt\d+$/.test(x.id))?.id;
    // Even without a link to IMDb, the year makes a match by name possible.
    return { ids: imdb ? { imdb } : {}, sure: true, year: Number(s.firstAired?.slice(0, 4)) || undefined };
  }
  if (!t.title || !hasTmdb()) return undefined;
  const found: any[] = (await tmdb(`/search/${kind}?query=${encodeURIComponent(t.title)}${t.year ? `&year=${t.year}` : ''}`)).results ?? [];
  const yearOf = (x: any) => Number((movie ? x.release_date : x.first_air_date)?.slice(0, 4)) || undefined;
  const fits = found.filter((x) => { const y = yearOf(x); return t.year ? y !== undefined && Math.abs(y - t.year) <= 1 : !t.before || !y || y <= t.before; });
  const same = fits.filter((x) => [x.title, x.name, x.original_title, x.original_name].some((n) => n && norm(n) === norm(t.title!)));
  const best = (same.length ? same : fits).sort((a, b) => (same.length ? b.vote_count - a.vote_count : 0))[0];
  return best && full(best.id, !!t.year && (same.length || fits.length) === 1);
}

const DAY = 86400_000, CHUNK = 200, WORKERS = 8;
const KEEP_DAYS = 150; // TMDB's terms allow copies to be kept for six months
const before = (days: number) => new Date(Date.now() - days * DAY).toISOString();
/**
 * Goes through the whole catalogue: titles people use first, then the rest by popularity, then copies that are getting old.
 * Each title is marked as it is done, so a restart carries on from the same place.
 */
export async function matchTitles(c: JobContext) {
  const waiting = get<{ n: number }>('SELECT count(*) n FROM titles WHERE tmdb_synced_at IS NULL')!.n + countMissing();
  const next = () => {
    for (const [sql, ...p] of [
      ['SELECT * FROM titles WHERE tmdb_synced_at IS NULL AND id IN (SELECT title_id FROM user_titles UNION SELECT title_id FROM plays UNION SELECT title_id FROM list_items) LIMIT ?'],
      ['SELECT * FROM titles WHERE tmdb_synced_at IS NULL ORDER BY votes DESC LIMIT ?'],
      ['SELECT * FROM titles WHERE tmdb_synced_at < ? ORDER BY tmdb_synced_at LIMIT ?', before(KEEP_DAYS)],
      // New releases often reach IMDb before TMDB, so they get another look sooner.
      ["SELECT * FROM titles WHERE kind IN ('movie', 'show') AND year >= ? AND tmdb_id IS NULL AND tmdb_synced_at < ? LIMIT ?", new Date().getUTCFullYear() - 1, before(14)],
    ] as [string, ...unknown[]][]) {
      const rows = all<Title>(sql, ...p, CHUNK);
      if (rows.length) return rows;
    }
    return missingFacts(CHUNK);
  };
  let done = 0, matched = 0, failed = 0, streak = 0;
  for (let rows = next(); rows.length; rows = next()) {
    const found: [Title, Answer][] = [], later: Title[] = [];
    let stop: unknown;
    const queue = [...rows];
    await Promise.all(Array.from({ length: WORKERS }, async () => {
      for (let t = queue.shift(); t && !stop; t = queue.shift()) {
        if (c.stopping() || !hasTmdb()) { stop = new Error(c.stopping() ? 'Curatarr is stopping' : 'The TMDB key was removed'); return; }
        try { found.push([t, await ask(t)]); streak = 0; } catch (e) {
          const status = e instanceof HttpError ? e.status : 0;
          // One broken title must not hold up the rest. An outage or a refused key must.
          if (status === 0 || status === 401 || status === 429 || ++streak >= 20) { stop = e; return; }
          later.push(t);
        }
      }
    }));
    // In small steps: saving 200 titles at once would hold up every page for a quarter of a second.
    for (let i = 0; i < found.length; i += 25) {
      tx(() => { for (const [t, a] of found.slice(i, i + 25)) { store(t, a); if (a.found) matched++; } });
      await new Promise((r) => setImmediate(r));
    }
    tx(() => {
      for (const t of later) { run('UPDATE titles SET tmdb_synced_at = ? WHERE id = ?', before(KEEP_DAYS - 1), t.id); skipFacts(t.id); } // again tomorrow
    });
    if (stop) throw stop;
    done += found.length; failed += later.length;
    c.progress(`Matched ${done.toLocaleString('en')} of ${Math.max(waiting, done).toLocaleString('en')} titles with TMDB`, waiting ? Math.min(1, done / waiting) : undefined);
  }
  return { checked: done, matched, failed };
}

// ---- TVDB: episodes ----
export const hasTvdb = () => !!getSettings('tvdb').apiKey;
let session: { for: string; token: Promise<string> } | undefined;
async function login(apiKey: string, pin: string): Promise<string> {
  try {
    return (await json<any>(`${config.tvdbUrl}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apikey: apiKey, ...(pin ? { pin } : {}) }) })).data.token;
  } catch (e) {
    throw e instanceof HttpError && e.status === 401 ? new HttpError(401, 'TVDB did not accept the key. Some keys also need a subscriber PIN.') : e;
  }
}
export const testTvdb = login;
/** TVDB trades the key for a token that lasts a month. It is kept in memory and renewed when refused. */
async function tvdb<T = any>(p: string, again = true): Promise<T> {
  const { apiKey, pin } = getSettings('tvdb');
  const who = `${apiKey}\n${pin}`;
  if (session?.for !== who) {
    const s = { for: who, token: login(apiKey, pin) };
    session = s;
    s.token.catch(() => { if (session === s) session = undefined; });
  }
  const used = session!;
  try {
    return (await json<any>(`${config.tvdbUrl}${p}`, { headers: { Authorization: `Bearer ${await used.token}` } })) as T;
  } catch (e) {
    if (!again || !(e instanceof HttpError && e.status === 401) || session !== used) throw e;
    session = undefined;
    return tvdb<T>(p, false);
  }
}
const tvdbIdOf = async (imdb: string): Promise<number | undefined> =>
  [(await unless404(tvdb(`/search/remoteid/${imdb}`)))?.data ?? []].flat().find((x: any) => x?.series?.id)?.series.id;
interface TvdbShow { id: number; status: string | null; overview: string | null; poster: string | null; airsTime: string | null; country: string | null; episodes: any[] }
export async function tvdbShow(t: Title): Promise<TvdbShow | undefined> {
  const series = async (id: number) => (await unless404(tvdb(`/series/${id}/extended?meta=translations&short=true`)))?.data;
  let s = t.tvdb_id ? await series(t.tvdb_id) : undefined;
  if (!s && t.imdb_id) {
    const id = await tvdbIdOf(t.imdb_id);
    if (id) s = await series(id);
  }
  if (!s) return undefined;
  const episodes: any[] = [];
  for (let page = 0; page < 100; page++) {
    const r = await tvdb(`/series/${s.id}/episodes/official/eng?page=${page}`);
    episodes.push(...(r.data?.episodes ?? []));
    if (!r.links?.next) break;
  }
  return {
    id: s.id, status: s.status?.name ?? null, episodes,
    airsTime: s.airsTime || null, country: s.originalCountry || s.originalNetwork?.country || null,
    overview: s.translations?.overviewTranslations?.find((x: any) => x.language === 'eng')?.overview || s.overview || null,
    poster: s.image ? new URL(s.image, 'https://artworks.thetvdb.com').href : null,
  };
}
