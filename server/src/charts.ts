import { randomBytes } from 'node:crypto';
import { AppError } from './auth.ts';
import { config } from './config.ts';
import { all, get, now, run, tx } from './db.ts';
import type { JobContext } from './jobs.ts';
import { errText, log } from './log.ts';
import { json } from './net.ts';
import { readAddress } from './remote.ts';
import { getSettings } from './settings.ts';
import { hasTmdb, tmdb } from './sources.ts';
import { matchTitle, norm, type Kind } from './titles.ts';

/**
 * Popular lists: charts from TMDB and Trakt, public lists by address, and what is popular on a streaming service in one country.
 * A background job reads them, so rules only ever look at the copy kept here. A list that stops working keeps its last contents.
 */
interface ChartRef { key: string; name: string }
export interface Chart {
  key: string; kind: Kind; name: string; country: string | null; source: string; address: string | null; removed: number;
  used_at: string | null; fetched_at: string | null; error: string | null; failing_since: string | null;
}
type Shipped = Pick<Chart, 'key' | 'kind' | 'name' | 'source'> & { address?: string };

const both = (key: (k: 'movie' | 'tv', plural: 'movies' | 'shows') => string, name: string, source: string): Shipped[] => [{ key: key('movie', 'movies'), kind: 'movie', name, source }, { key: key('tv', 'shows'), kind: 'show', name, source }];
const MDB = `${config.mdblistUrl}/lists`, LU = config.stevenluUrl;
const at = (key: string, kind: Kind, name: string, source: string, address: string): Shipped => ({ key: `url:${key}`, kind, name, source, address });
/** IMDb and JustWatch do not let programs read their charts, so those come from the copies MDBList publishes. */
const SHIPPED: Shipped[] = [
  ...both((k) => `tmdb:trending/${k}/week`, 'Trending on TMDB', 'TMDB'), ...both((k) => `tmdb:${k}/popular`, 'Popular on TMDB', 'TMDB'), ...both((k) => `tmdb:${k}/top_rated`, 'Top rated on TMDB', 'TMDB'),
  { key: 'tmdb:movie/now_playing', kind: 'movie', name: 'In cinemas', source: 'TMDB' }, { key: 'tmdb:movie/upcoming', kind: 'movie', name: 'Coming to cinemas', source: 'TMDB' }, { key: 'tmdb:tv/airing_today', kind: 'show', name: 'Airing today', source: 'TMDB' },
  at('imdb-moviemeter', 'movie', 'IMDb Moviemeter', 'IMDb, through MDBList', `${MDB}/official/movies/moviemeter/json`), at('imdb-tvmeter', 'show', 'IMDb TVmeter', 'IMDb, through MDBList', `${MDB}/official/shows/moviemeter/json`),
  at('imdb-top-movies', 'movie', 'IMDb Top 250', 'IMDb, through MDBList', `${MDB}/snoak/imdb-top-250-movies/json`), at('imdb-top-shows', 'show', 'IMDb Top 250', 'IMDb, through MDBList', `${MDB}/snoak/imdb-top-250-shows/json`),
  at('justwatch-movies', 'movie', 'JustWatch streaming chart', 'JustWatch, through MDBList', `${MDB}/official/movies/justwatch-streaming-charts/json`), at('justwatch-shows', 'show', 'JustWatch streaming chart', 'JustWatch, through MDBList', `${MDB}/official/shows/justwatch-streaming-charts/json`),
  ...both((_, k) => `trakt:${k}/trending`, 'Trending on Trakt', 'Trakt'), ...both((_, k) => `trakt:${k}/popular`, 'Popular on Trakt', 'Trakt'), ...both((_, k) => `trakt:${k}/anticipated`, 'Most anticipated on Trakt', 'Trakt'),
  ...both((_, k) => `trakt:${k}/watched/weekly`, 'Most watched this week on Trakt', 'Trakt'), ...both((_, k) => `trakt:${k}/watched/yearly`, 'Most watched this year on Trakt', 'Trakt'),
  { key: 'trakt:movies/boxoffice', kind: 'movie', name: 'Weekend box office', source: 'Trakt' },
  at('stevenlu', 'movie', 'StevenLu popular movies', 'StevenLu', `${LU}/movies.json`), at('stevenlu-metacritic-70', 'movie', 'StevenLu, Metacritic 70 and up', 'StevenLu', `${LU}/movies-metacritic-min70.json`),
  at('stevenlu-imdb-7', 'movie', 'StevenLu, IMDb 7 and up', 'StevenLu', `${LU}/movies-imdb-min7.json`), at('stevenlu-tomatoes-70', 'movie', 'StevenLu, Rotten Tomatoes 70 and up', 'StevenLu', `${LU}/movies-rottentomatoes-min70.json`),
  at('digital-releases', 'movie', 'New digital releases', 'MDBList, by snoak', `${MDB}/snoak/latest-movies-digital-release/json`), at('anime', 'show', 'Trending anime', 'MDBList, by snoak', `${MDB}/snoak/trending-anime-shows/json`),
];

const HOUR = 3600_000, STALE = 11 * HOUR, RETRY = 5 * 60_000, UNUSED = 30 * 24 * HOUR;
const PAGES = 25; // of 20 titles, for a streaming service
const isShipped = (key: string) => SHIPPED.some((x) => x.key === key);
const isService = (key: string) => key.startsWith('service:');
const SERVICE = /^service:(movie|show):([A-Z]{2}):(\d{1,7})$/;
const hasTrakt = () => !!getSettings('trakt').clientId;
/** What a list still needs before it can be read. */
export const missing = (key: string) => (/^(tmdb|service):/.test(key) && !hasTmdb() ? 'TMDB' : key.startsWith('trakt:') && !hasTrakt() ? 'Trakt' : null);
const chartOf = (key: string) => get<Chart>('SELECT * FROM charts WHERE key = ?', key);
const filled = (key: string) => !!get('SELECT 1 FROM chart_titles WHERE chart = ?', key);

/** Brings the lists that come with the app up to date. Those an administrator removed stay removed. */
function seedCharts() {
  const have = new Map(all<Chart>('SELECT * FROM charts').map((c) => [c.key, c]));
  for (const s of SHIPPED) {
    const h = have.get(s.key);
    if (h?.name === s.name && h.source === s.source && h.address === (s.address ?? null)) continue;
    run('INSERT INTO charts (key, kind, name, source, address) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET name = excluded.name, source = excluded.source, address = excluded.address', s.key, s.kind, s.name, s.source, s.address ?? null);
  }
  for (const key of have.keys()) if (/^(tmdb|trakt|url):/.test(key) && !isShipped(key)) run('DELETE FROM charts WHERE key = ?', key);
}

// ---- Reading them ----
const place = (kind: Kind, x: any) => matchTitle({ kind, ids: { tmdb: x.id }, title: x.title ?? x.name, year: Number(String(x.release_date ?? x.first_air_date ?? '').slice(0, 4)) || undefined }).row?.id;
async function tmdbPages(kind: Kind, path: string, max: number) {
  const read = (page: number) => tmdb<{ results?: any[]; total_pages?: number }>(`/${path}${path.includes('?') ? '&' : '?'}page=${page}`);
  const first = await read(1), rest = await Promise.all(Array.from({ length: Math.min(max, first.total_pages ?? 1) - 1 }, (_, i) => read(i + 2)));
  return [first, ...rest].flatMap((p) => p.results ?? []).map((x) => place(kind, x));
}
async function read(c: Chart): Promise<(number | undefined)[]> {
  const service = c.key.match(SERVICE);
  if (service) return tmdbPages(c.kind, `discover/${c.kind === 'movie' ? 'movie' : 'tv'}?sort_by=popularity.desc&watch_region=${service[2]}&with_watch_providers=${service[3]}&with_watch_monetization_types=flatrate%7Cfree%7Cads`, PAGES);
  if (c.key.startsWith('tmdb:')) return tmdbPages(c.kind, c.key.slice(5), 5);
  if (c.key.startsWith('trakt:')) {
    const rows = await json<any[]>(`${config.traktUrl}/${c.key.slice(6)}?limit=100`, { headers: { 'trakt-api-version': '2', 'trakt-api-key': getSettings('trakt').clientId } });
    return rows.map((r) => { const x = r.movie ?? r.show ?? r; return matchTitle({ kind: c.kind, ids: { imdb: x.ids?.imdb, tmdb: x.ids?.tmdb, tvdb: x.ids?.tvdb }, title: x.title, year: x.year ?? undefined }).row?.id; });
  }
  return readAddress(c.address!, c.kind);
}
function fill(key: string, found: (number | undefined)[]) {
  const ids = [...new Set(found.filter((x): x is number => !!x))];
  tx(() => {
    run('DELETE FROM chart_titles WHERE chart = ?', key);
    ids.forEach((id, i) => run('INSERT INTO chart_titles VALUES (?, ?, ?)', key, id, i + 1));
    run('UPDATE charts SET fetched_at = ?, error = NULL, failing_since = NULL WHERE key = ?', now(), key);
  });
}
const inflight = new Map<string, Promise<void>>(), failed = new Map<string, number>();
/** Reads one list again. What it held stays when that fails, or when nothing at all comes back. */
export function refreshChart(key: string): Promise<void> {
  const busy = inflight.get(key);
  if (busy) return busy;
  const work = (async () => {
    const c = chartOf(key);
    if (!c) throw new AppError(404, 'That list does not exist');
    try {
      const found = await read(c);
      if (!found.some(Boolean)) throw new Error('It returned no titles');
      fill(key, found);
      failed.delete(key);
    } catch (e) {
      failed.set(key, Date.now());
      run('UPDATE charts SET error = ?, failing_since = coalesce(failing_since, ?) WHERE key = ?', errText(e), now(), key);
      log.warn('Could not read a popular list', { list: c.name, country: c.country, error: errText(e) });
      throw e;
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, work);
  return work;
}

/** Lists somebody's rules still name. */
const inRules = () => new Set(all<{ key: string }>("SELECT DISTINCT json_extract(c.value, '$.key') key FROM lists l, json_each(l.rules, '$.charts') c WHERE l.mode = 'smart'").map((x) => x.key));
export async function refreshCharts(c: JobContext) {
  seedCharts();
  const used = inRules(), old = Date.now() - UNUSED;
  // Streaming services come and go with the people who look at them.
  for (const x of all<Chart>("SELECT * FROM charts WHERE key LIKE 'service:%'")) if (!used.has(x.key) && Date.parse(x.used_at ?? '') < old) run('DELETE FROM charts WHERE key = ?', x.key);
  const due = all<Chart>('SELECT * FROM charts WHERE NOT removed').filter((x) => !missing(x.key) && (!x.fetched_at || Date.now() - Date.parse(x.fetched_at) > STALE || !filled(x.key)));
  const total = due.length, problems: string[] = [];
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let x = due.shift(); x && !c.stopping(); x = due.shift()) {
      try { await refreshChart(x.key); } catch (e) { problems.push(`${x.name}: ${errText(e)}`); }
      c.progress(x.name, 1 - due.length / total);
    }
  }));
  return { refreshed: total - due.length - problems.length, failed: problems };
}

/**
 * Makes sure that rules have something to look at. Only a list that was never read is waited for; the background job keeps the rest
 * fresh. One broken list does not stand in the way of the others.
 */
export async function ensureCharts(charts: ChartRef[]) {
  if (!charts.length) return;
  const problems: unknown[] = [];
  await Promise.all(charts.map(async ({ key, name }) => {
    let c = chartOf(key);
    const service = key.match(SERVICE);
    if (!c && service) {
      run('INSERT INTO charts (key, kind, name, country, source) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', key, service[1], name.replace(/ · [^·]*$/, ''), service[2], 'TMDB, with data from JustWatch');
      c = chartOf(key);
    }
    if (!c || c.removed) return;
    if (!c.used_at || Date.now() - Date.parse(c.used_at) > 24 * HOUR) run('UPDATE charts SET used_at = ? WHERE key = ?', now(), key);
    if (filled(key)) return;
    const need = missing(key);
    if (need) problems.push(new AppError(400, `${name} needs ${need === 'TMDB' ? 'a TMDB key' : 'a Trakt app'}. An administrator can add one in Settings, Services.`));
    else if (c.error && Date.now() - (failed.get(key) ?? 0) < RETRY) problems.push(new AppError(502, `${name} could not be read: ${c.error}`));
    else await refreshChart(key).catch((e) => problems.push(e));
  }));
  if (problems.length && !charts.some((x) => filled(x.key))) throw problems[0];
}

// ---- Choosing them ----
let known: { at: number; value: Promise<Record<Kind, Provider[]>> } | undefined;
interface Provider { id: number; name: string; places: Map<string, number> }
/** Every service TMDB knows, with the countries it runs in and how prominent it is there. */
function providers() {
  if (known && Date.now() - known.at < 24 * HOUR) return known.value;
  const one = async (k: string) => ((await tmdb<{ results?: any[] }>(`/watch/providers/${k}`)).results ?? []).map((p): Provider => ({
    id: p.provider_id, name: String(p.provider_name).trim(), places: new Map(Object.entries(p.display_priorities ?? {}).filter(([c]) => /^[A-Z]{2}$/.test(c)) as [string, number][]),
  }));
  const value = Promise.all([one('movie'), one('tv')]).then(([movie, show]) => ({ movie, show }));
  known = { at: Date.now(), value };
  value.catch(() => { known = undefined; });
  return value;
}
const regions = new Intl.DisplayNames('en', { type: 'region' });
const countryName = (c: string) => { try { return regions.of(c) ?? c; } catch { return c; } };
const SHORT: Record<string, string> = { uk: 'GB', usa: 'US', america: 'US', england: 'GB', uae: 'AE', korea: 'KR' };
const FIRST = ['US', 'GB', 'IN', 'CA', 'AU', 'DE', 'FR', 'BR', 'JP', 'KR'];
/** Finds lists, and streaming services written like "netflix", "netflix india" or "sony liv in". The reader's own country comes first. */
export async function searchCharts(kind: Kind, q: string, home: string) {
  seedCharts();
  const words = q.trim().split(/\s+/).filter(Boolean), text = norm(words.join(''));
  const lists = all<Chart>("SELECT * FROM charts WHERE kind = ? AND NOT removed AND key NOT LIKE 'service:%' ORDER BY rowid", kind).filter((c) => !missing(c.key) && words.every((w) => norm(c.name + c.source).includes(norm(w))))
    .map((c) => ({ key: c.key, name: c.name, source: c.source }));
  if (!hasTmdb()) return lists;
  const found: { key: string; name: string; source: string; score: number }[] = [];
  const rank = (c: string) => (c === home ? -1 : FIRST.includes(c) ? FIRST.indexOf(c) : FIRST.length);
  for (const p of (await providers().catch(() => ({ movie: [], show: [] })))[kind]) {
    const name = norm(p.name);
    // The country can stand behind the service: every way to split the words is tried, the longest service name first.
    let match: { place?: string; exact: boolean } | undefined;
    for (let n = words.length; n > 0 && !match; n--) {
      const head = norm(words.slice(0, n).join('')), tail = norm(words.slice(n).join(''));
      if (!head || !name.includes(head)) continue;
      if (n === words.length) match = { exact: name === head };
      else if (tail) match = { place: tail, exact: name === head };
    }
    if (text && !match) continue;
    for (const [c, priority] of p.places) {
      if (!text && c !== home) continue;
      if (match?.place && !(SHORT[match.place] === c || c.toLowerCase() === match.place || norm(countryName(c)).startsWith(match.place))) continue;
      found.push({ key: `service:${kind}:${c}:${p.id}`, name: `${p.name} · ${countryName(c)}`, source: 'Streaming', score: (match?.exact ? 0 : 1000) + rank(c) * 60 + Math.min(priority, 50) });
    }
  }
  const best = found.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name)).slice(0, text ? 14 : 10).map(({ score: _, ...x }) => x);
  return [...lists, ...best];
}

/** Rules saved before popular lists named services and one country for all of them. */
export function withCharts(given: any): any {
  if (!given || typeof given !== 'object') return given;
  const { services, serviceCountry, ...r } = given;
  if (Array.isArray(r.charts)) r.charts = r.charts.filter((x: any) => !String(x?.key).startsWith('own:')); // known only to the server they were added on
  if (r.sort === 'streaming') r.sort = services?.length || r.charts?.length ? 'chart' : 'trend';
  if (Array.isArray(services) && services.length && serviceCountry) r.charts = [...(r.charts ?? []), ...services.map((id: number) => ({ key: `service:${r.kind}:${serviceCountry}:${id}`, name: `Streaming service ${id} · ${serviceCountry}` }))];
  return r;
}

// ---- For administrators ----
export function chartOverview() {
  seedCharts();
  const uses = new Map(all<{ key: string; n: number }>("SELECT json_extract(c.value, '$.key') key, count(DISTINCT l.id) n FROM lists l, json_each(l.rules, '$.charts') c WHERE l.mode = 'smart' GROUP BY 1").map((x) => [x.key, x.n]));
  return all<Chart & { titles: number }>('SELECT c.*, (SELECT count(*) FROM chart_titles t WHERE t.chart = c.key) titles FROM charts c ORDER BY c.kind, c.source, c.name, c.country').map((c) => ({
    key: c.key, kind: c.kind, name: c.country ? `${c.name} · ${countryName(c.country)}` : c.name, source: c.source, address: c.address, removed: !!c.removed, own: c.key.startsWith('own:'), service: isService(c.key),
    titles: c.titles, fetchedAt: c.fetched_at, error: c.error, failingSince: c.failing_since, needs: missing(c.key), usedBy: uses.get(c.key) ?? 0,
  }));
}
/** Read before it is saved, so that an address that does not work never becomes a list. */
export async function addChart(kind: Kind, name: string, address: string) {
  if (get("SELECT 1 FROM charts WHERE address = ? AND kind = ? AND NOT removed", address, kind)) throw new AppError(400, 'That address is already there');
  const found = await readAddress(address, kind);
  if (!found.length) throw new AppError(400, 'That address holds no titles Curatarr knows');
  const key = `own:${randomBytes(6).toString('hex')}`;
  run('INSERT INTO charts (key, kind, name, source, address) VALUES (?, ?, ?, ?, ?)', key, kind, name, new URL(address).host.replace(/^www\./, ''), address);
  fill(key, found);
  return { key, titles: found.length };
}
/** A list that comes with the app is only put away, or the next start would bring it back. */
export function removeChart(key: string) {
  if (!chartOf(key)) throw new AppError(404, 'That list does not exist');
  if (!isShipped(key)) run('DELETE FROM charts WHERE key = ?', key);
  else tx(() => { run('UPDATE charts SET removed = 1, fetched_at = NULL, error = NULL, failing_since = NULL WHERE key = ?', key); run('DELETE FROM chart_titles WHERE chart = ?', key); });
}
export const restoreChart = (key: string) => run('UPDATE charts SET removed = 0 WHERE key = ?', key);
