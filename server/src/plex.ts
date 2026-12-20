import { config } from './config.ts';
import { all, get, now, run } from './db.ts';
import { errText, log } from './log.ts';
import { HttpError, json } from './net.ts';
import { getRaw, getSettings, setRaw } from './settings.ts';
import { ensureEpisode, resolveTitle, type Ids, type Title } from './titles.ts';
import { addPlay, setState } from './tracking.ts';

const clientId = () => {
  let id = getRaw<string>('plexClientId');
  if (!id) setRaw('plexClientId', (id = crypto.randomUUID()));
  return id;
};
const headers = (token?: string) => ({
  'X-Plex-Product': 'Curatarr', 'X-Plex-Version': config.version, 'X-Plex-Client-Identifier': clientId(), ...(token ? { 'X-Plex-Token': token } : {}),
});

export async function plex<T = any>(path: string, conn: { url: string; token: string } = getSettings('plex'), timeout = 30_000): Promise<T> {
  try {
    return (await json<{ MediaContainer: T }>(conn.url.replace(/\/+$/, '') + path, { headers: headers(conn.token), timeout })).MediaContainer;
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) throw new HttpError(401, 'Plex rejected the token');
    throw e;
  }
}

// Signing in through plex.tv is a convenience. A server address and token typed in by hand work without it.
export async function startPin() {
  const pin = await json<{ id: number; code: string }>('https://plex.tv/api/v2/pins?strong=true', { method: 'POST', headers: headers() });
  return { id: pin.id, url: `https://app.plex.tv/auth#?${new URLSearchParams({ clientID: clientId(), code: pin.code, 'context[device][product]': 'Curatarr' })}` };
}
export async function checkPin(id: number) {
  const pin = await json<{ authToken: string | null }>(`https://plex.tv/api/v2/pins/${id}`, { headers: headers() });
  if (!pin.authToken) return { ready: false as const };
  const res = await json<any[]>('https://plex.tv/api/v2/resources?includeHttps=1', { headers: headers(pin.authToken) });
  const servers = res.filter((r) => r.provides?.includes('server') && r.owned).map((r) => ({
    name: r.name as string, token: r.accessToken as string, urls: (r.connections as any[]).filter((c) => !c.relay).sort((a, b) => +b.local - +a.local).map((c) => c.uri as string),
  }));
  return { ready: true as const, servers };
}

export async function testPlex(conn: { url: string; token: string }) {
  const id = await plex<{ friendlyName?: string; machineIdentifier: string; version?: string }>('/', conn, 10_000);
  if (!id?.machineIdentifier) throw new Error('That address did not answer like a Plex server');
  return { name: id.friendlyName ?? 'Plex', machineId: id.machineIdentifier, version: id.version ?? '' };
}

export async function syncAccounts(ownerUserId?: number) {
  const { Account = [] } = await plex<{ Account?: { id: number; name: string }[] }>('/accounts');
  for (const a of Account) {
    if (!a.name) continue;
    run('INSERT INTO plex_accounts VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET name = excluded.name', a.id, a.name, a.id === 1 ? ownerUserId ?? null : null);
  }
}

export function guids(g: { id: string }[] | undefined): Ids {
  const ids: Ids = {};
  for (const { id } of g ?? []) {
    const [k, v] = id.split('://');
    if (k === 'imdb') ids.imdb = v;
    else if (k === 'tmdb') ids.tmdb = Number(v);
    else if (k === 'tvdb') ids.tvdb = Number(v);
  }
  return ids;
}

type Meta = { title?: string; year?: number; Guid?: { id: string }[] };
type Cache = Map<string, Meta | null>;
async function metadata(key: string | undefined, cache: Cache): Promise<Meta | null> {
  const rk = key?.split('/').pop();
  if (!rk || !getSettings('plex').url) return null;
  if (!cache.has(rk)) {
    try {
      cache.set(rk, (await plex<{ Metadata?: Meta[] }>(`/library/metadata/${encodeURIComponent(rk)}?includeGuids=1`)).Metadata?.[0] ?? null);
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
      cache.set(rk, null); // deleted from the server since it was watched
    }
  }
  return cache.get(rk)!;
}

interface Item {
  type: string; title?: string; year?: number; ratingKey?: string; key?: string; Guid?: { id: string }[];
  grandparentTitle?: string; grandparentRatingKey?: string; grandparentKey?: string; parentIndex?: number; index?: number;
}
export async function resolvePlexItem(m: Item, cache: Cache = new Map()): Promise<{ title: Title; episodeId: number | null } | undefined> {
  if (m.type === 'movie') {
    const full = m.Guid ? m : await metadata(m.ratingKey ?? m.key, cache);
    const title = resolveTitle({ kind: 'movie', ids: guids(full?.Guid), title: m.title, year: m.year ?? full?.year });
    return title && { title, episodeId: null };
  }
  if (m.type !== 'episode' || m.parentIndex === undefined || m.index === undefined) return undefined;
  // The GUIDs on an episode identify the episode, so the show has to be looked up separately.
  const show = await metadata(m.grandparentRatingKey ?? m.grandparentKey, cache);
  let title = resolveTitle({ kind: 'show', ids: guids(show?.Guid), title: m.grandparentTitle, year: show?.year });
  if (!title && m.Guid) {
    const ids = guids(m.Guid);
    title = get<Title>('SELECT t.* FROM episodes e JOIN titles t ON t.id = e.title_id WHERE e.tvdb_id = ? OR e.imdb_id = ? LIMIT 1', ids.tvdb ?? -1, ids.imdb ?? '-');
  }
  return title && { title, episodeId: ensureEpisode(title.id, m.parentIndex, m.index) };
}

const userFor = (accountId: number, name?: string) =>
  get<{ user_id: number | null }>('SELECT user_id FROM plex_accounts WHERE account_id = ? OR name = ? ORDER BY account_id = ? DESC LIMIT 1', accountId, name ?? '', accountId)?.user_id ?? undefined;

/** Reads the server's play history. This works without Plex Pass; webhooks only make it faster. */
export async function syncPlex(progress: (m: string) => void) {
  await syncAccounts();
  const mapped = new Set(all<{ account_id: number }>('SELECT account_id FROM plex_accounts WHERE user_id IS NOT NULL').map((a) => a.account_id));
  const since = Math.max(0, (getRaw<number>('plexCursor') ?? 0) - 86400);
  const cache: Cache = new Map();
  let newest = since, start = 0, added = 0, seen = 0;
  const unmatched: string[] = [];
  for (;;) {
    const page = await plex<{ totalSize?: number; size: number; Metadata?: (Item & { viewedAt: number; accountID: number })[] }>(
      `/status/sessions/history/all?sort=viewedAt%3Aasc&viewedAt%3E=${since}&X-Plex-Container-Start=${start}&X-Plex-Container-Size=200`);
    const items = page.Metadata ?? [];
    for (const m of items) {
      newest = Math.max(newest, m.viewedAt ?? 0);
      const userId = mapped.has(m.accountID) ? userFor(m.accountID) : undefined;
      if (!userId || !m.viewedAt || (m.type !== 'movie' && m.type !== 'episode')) continue;
      seen++;
      const hit = await resolvePlexItem(m, cache);
      if (!hit) { unmatched.push(m.grandparentTitle ? `${m.grandparentTitle} ${m.parentIndex}x${m.index}` : m.title ?? 'Unknown'); continue; }
      if (addPlay({ userId, titleId: hit.title.id, episodeId: hit.episodeId, at: new Date(m.viewedAt * 1000).toISOString(), source: 'plex' })) added++;
    }
    start += items.length;
    progress(`Read ${start} plays`);
    if (!items.length || start >= (page.totalSize ?? 0)) break;
  }
  setRaw('plexCursor', newest);
  return { read: seen, added, unmatched: unmatched.slice(0, 200), unmatchedCount: unmatched.length };
}

export async function handleWebhook(p: { event?: string; rating?: number; Account?: { id: number; title: string }; Metadata?: Item & { userRating?: number; librarySectionType?: string } }) {
  if (!p.Metadata || !p.Account || (p.event !== 'media.scrobble' && p.event !== 'media.rate')) return 'ignored';
  const userId = userFor(p.Account.id, p.Account.title);
  if (!userId) return 'unmapped account';
  try {
    if (p.event === 'media.scrobble') {
      const hit = await resolvePlexItem(p.Metadata);
      if (!hit) { log.warn('Plex reported something that could not be identified', { title: p.Metadata.grandparentTitle ?? p.Metadata.title }); return 'unmatched'; }
      return addPlay({ userId, titleId: hit.title.id, episodeId: hit.episodeId, at: now(), source: 'plex' }) ? 'recorded' : 'duplicate';
    }
    const kind = p.Metadata.type;
    if (kind !== 'movie' && kind !== 'show') return 'ignored';
    const t = resolveTitle({ kind, ids: guids(p.Metadata.Guid), title: p.Metadata.title, year: p.Metadata.year });
    const r = Math.round(Number(p.rating ?? p.Metadata.userRating));
    if (!t || !(r >= 1 && r <= 10)) return 'ignored';
    setState(userId, t.id, { rating: r });
    return 'rated';
  } catch (e) {
    log.warn('Plex webhook failed; the next history sync will pick this up', { error: errText(e) });
    return 'deferred';
  }
}
