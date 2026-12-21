import { AppError } from './auth.ts';
import { get, now, run, tx } from './db.ts';
import { errText, log } from './log.ts';
import { hasTmdb, tmdb } from './sources.ts';
import { matchTitle, type Kind } from './titles.ts';

/**
 * What is popular on a streaming service in one country, from TMDB, whose data on services comes from JustWatch.
 * The first 500 titles are kept for each service somebody has chosen, and read again once a day when they are used.
 */
const PAGES = 25; // of 20 titles
const FRESH = 20 * 3600_000;
const RETRY = 5 * 60_000;
export interface Streaming { kind: Kind; services: number[]; serviceCountry: string }
interface Chart { name: string; fetched_at: string }

const inflight = new Map<string, Promise<void>>();
const failed = new Map<string, number>();
const chartOf = (kind: Kind, country: string, service: number) => get<Chart>('SELECT name, fetched_at FROM streaming_charts WHERE kind = ? AND country = ? AND service = ?', kind, country, service);
export const serviceName = (kind: Kind, country: string, service: number) => chartOf(kind, country, service)?.name ?? 'a streaming service';

/** Fetches the charts that rules need. A chart that cannot be updated stays as it was; one that was never read is an error. */
export async function ensureStreaming(r: Streaming) {
  if (!r.services.length) return;
  if (!r.serviceCountry) throw new AppError(400, 'Choose a country for the streaming services');
  await Promise.all(r.services.map(async (service) => {
    const key = `${r.kind} ${r.serviceCountry} ${service}`, have = chartOf(r.kind, r.serviceCountry, service);
    if (have && (Date.now() - Date.parse(have.fetched_at) < FRESH || Date.now() - (failed.get(key) ?? 0) < RETRY)) return;
    if (!hasTmdb()) {
      if (have) return;
      throw new AppError(400, 'Streaming services need a TMDB key. An administrator can add one in Settings, Services.');
    }
    let work = inflight.get(key);
    if (!work) { work = fetchChart(r.kind, r.serviceCountry, service, !!have).finally(() => inflight.delete(key)); inflight.set(key, work); }
    try { await work; failed.delete(key); } catch (e) {
      failed.set(key, Date.now());
      log.warn('Could not read what is popular on a streaming service', { service, country: r.serviceCountry, error: errText(e) });
      if (!have) throw e;
    }
  }));
}

async function fetchChart(kind: Kind, country: string, service: number, had: boolean) {
  const path = `/discover/${kind === 'movie' ? 'movie' : 'tv'}?sort_by=popularity.desc&watch_region=${country}&with_watch_providers=${service}&with_watch_monetization_types=flatrate%7Cfree%7Cads`;
  const read = (page: number) => tmdb<{ results?: any[]; total_pages?: number }>(`${path}&page=${page}`);
  const name = (await servicesIn(country)).find((s) => s.id === service)?.name ?? `Service ${service}`;
  const first = await read(1);
  const rest = await Promise.all(Array.from({ length: Math.min(PAGES, first.total_pages ?? 1) - 1 }, (_, i) => read(i + 2)));
  const found = [first, ...rest].flatMap((p) => p.results ?? []);
  if (!found.length && had) throw new Error('TMDB returned nothing, so the previous titles were kept');
  tx(() => {
    run('INSERT INTO streaming_charts VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET name = excluded.name, fetched_at = excluded.fetched_at', kind, country, service, name, now());
    run('DELETE FROM streaming_titles WHERE kind = ? AND country = ? AND service = ?', kind, country, service);
    found.forEach((x, i) => {
      const title = matchTitle({ kind, ids: { tmdb: x.id }, title: x.title ?? x.name, year: Number(String(x.release_date ?? x.first_air_date ?? '').slice(0, 4)) || undefined }).row;
      if (title) run('INSERT OR IGNORE INTO streaming_titles VALUES (?, ?, ?, ?, ?)', kind, country, service, title.id, i + 1);
    });
  });
}

// ---- What can be chosen ----
const DAY = 86400_000;
const kept = new Map<string, { at: number; value: Promise<any> }>();
function daily<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < DAY) return hit.value;
  const value = load();
  kept.set(key, { at: Date.now(), value });
  value.catch(() => kept.delete(key));
  return value;
}
const COUNTRY = /^[A-Z]{2}$/;
/** Services in a country, the best known first. Some only have movies and others only shows, so both lists are joined. */
export const servicesIn = (country: string) => daily(`services ${country}`, async () => {
  const both = await Promise.all(['movie', 'tv'].map((k) => tmdb<{ results?: any[] }>(`/watch/providers/${k}?watch_region=${country}`)));
  const byId = new Map<number, { id: number; name: string; place: number }>();
  for (const p of both.flatMap((b) => b.results ?? [])) {
    const place = p.display_priorities?.[country] ?? p.display_priority ?? 999, was = byId.get(p.provider_id);
    if (!was || place < was.place) byId.set(p.provider_id, { id: p.provider_id, name: String(p.provider_name).trim(), place });
  }
  return [...byId.values()].sort((a, b) => a.place - b.place).map(({ id, name }) => ({ id, name }));
});
export async function choices(country: string) {
  if (!hasTmdb()) return { ready: false, countries: [], services: [] };
  const countries = await daily('countries', async () => ((await tmdb<{ results?: any[] }>('/watch/providers/regions')).results ?? []).map((x) => String(x.iso_3166_1)).filter((x) => COUNTRY.test(x)));
  return { ready: true, countries, services: countries.includes(country) ? await servicesIn(country) : [] };
}
