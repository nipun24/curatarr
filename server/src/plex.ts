import { config } from './config.ts';
import { all, get, now, run, tx } from './db.ts';
import { enqueue } from './jobs.ts';
import { errText, log } from './log.ts';
import { HttpError, json } from './net.ts';
import { getRaw, getSettings, setRaw } from './settings.ts';
import { ensureEpisode, matchTitle, norm, resolveTitle, type Ids, type Title } from './titles.ts';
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

let rereads = 0;
/** Reads the history again from the chosen starting point. A sync that is already running starts over, so it cannot skip what changed. */
export function rereadPlex() {
  rereads++;
  setRaw('plexCursor', 0);
  if (getSettings('plex').token) enqueue('plex.sync');
}

/** Reads the server's play history. This works without Plex Pass; webhooks only make it faster. */
export async function syncPlex(progress: (m: string) => void) {
  for (;;) {
    const at = rereads;
    try {
      const r = await readHistory(progress, () => at !== rereads);
      if (r) return r;
    } catch (e) {
      if (at === rereads) throw e;
    }
  }
}

/** Returns nothing if `changed` became true on the way, as what was read may no longer apply. */
async function readHistory(progress: (m: string) => void, changed: () => boolean) {
  const { from, token } = getSettings('plex');
  if (!token) return { read: 0, added: 0, unmatched: 0 };
  await syncAccounts();
  if (changed()) return undefined;
  const mapped = new Set(all<{ account_id: number }>('SELECT account_id FROM plex_accounts WHERE user_id IS NOT NULL').map((a) => a.account_id));
  const cursor = getRaw<number>('plexCursor') ?? 0;
  if (!cursor) run('DELETE FROM plex_missed WHERE dismissed = 0');
  const since = Math.max(from, cursor - 86400, 0);
  const cache: Cache = new Map();
  let newest = Math.max(cursor, since), start = 0, added = 0, seen = 0, unmatched = 0;
  for (;;) {
    const page = await plex<{ totalSize?: number; size: number; Metadata?: (Item & { viewedAt: number; accountID: number })[] }>(
      `/status/sessions/history/all?sort=viewedAt%3Aasc&viewedAt%3E=${since}&X-Plex-Container-Start=${start}&X-Plex-Container-Size=200`);
    if (changed()) return undefined;
    const items = page.Metadata ?? [];
    for (const m of items) {
      newest = Math.max(newest, m.viewedAt ?? 0);
      const userId = mapped.has(m.accountID) ? userFor(m.accountID) : undefined;
      if (!userId || !m.viewedAt || m.viewedAt < from || (m.type !== 'movie' && m.type !== 'episode')) continue;
      seen++;
      const hit = await resolvePlexItem(m, cache);
      if (changed()) return undefined;
      const missed = [m.accountID, m.type, (m.type === 'episode' ? m.grandparentTitle : undefined) ?? m.title ?? 'Unknown', m.parentIndex ?? null, m.index ?? null, m.viewedAt];
      if (!hit) { unmatched++; run('INSERT INTO plex_missed (account_id, type, title, season, number, viewed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', ...missed); continue; }
      run('DELETE FROM plex_missed WHERE account_id = ? AND type = ? AND title = ? AND season IS ? AND number IS ? AND viewed_at = ?', ...missed);
      if (addPlay({ userId, titleId: hit.title.id, episodeId: hit.episodeId, at: new Date(m.viewedAt * 1000).toISOString(), source: 'plex' })) added++;
    }
    start += items.length;
    progress(`Read ${start} plays`);
    if (!items.length || start >= (page.totalSize ?? 0)) break;
  }
  setRaw('plexCursor', newest);
  return { read: seen, added, unmatched };
}

interface Missed { type: string; title: string; season: number | null; number: number | null; viewed_at: number; name: string | null; user_id: number | null }
/**
 * Plays that could not be identified, one row for each film or show. Left out is what was dismissed, and what the same person
 * marked by hand under the same name after that play. Other viewings do not count: they may be of a film that shares the name.
 */
export function missedPlays() {
  const byHand = new Map<string, { season: number | null; number: number | null; at: number }[]>();
  const marked = (m: Missed) => {
    if (!m.user_id) return false;
    const kind = m.type === 'movie' ? 'movie' : 'show', name = norm(m.title), key = `${m.user_id} ${kind} ${name}`;
    let plays = byHand.get(key);
    if (!plays) byHand.set(key, plays = all<{ season: number | null; number: number | null; created_at: string }>(
      `SELECT e.season, e.number, p.created_at FROM titles t JOIN plays p ON p.title_id = t.id AND p.user_id = ? LEFT JOIN episodes e ON e.id = p.episode_id
       WHERE t.kind = ? AND (t.norm = ? OR t.norm_original = ?) AND p.source = 'manual'`, m.user_id, kind, name, name).map((p) => ({ season: p.season, number: p.number, at: Date.parse(p.created_at) / 1000 })));
    return plays.some((p) => p.at >= m.viewed_at && (kind === 'movie' || (p.season === m.season && p.number === m.number)));
  };
  const open = all<Missed>('SELECT m.*, a.name, a.user_id FROM plex_missed m LEFT JOIN plex_accounts a ON a.account_id = m.account_id WHERE m.dismissed = 0 ORDER BY m.viewed_at DESC').filter((m) => !marked(m));
  const items = new Map<string, { type: string; title: string; plays: number; season: number | null; number: number | null; lastAt: number; accounts: Set<string> }>();
  for (const m of open) {
    const key = `${m.type} ${m.title}`, x = items.get(key) ?? { type: m.type, title: m.title, plays: 0, season: m.season, number: m.number, lastAt: m.viewed_at, accounts: new Set<string>() };
    x.plays++;
    if (m.name) x.accounts.add(m.name);
    items.set(key, x);
  }
  return { total: open.length, items: [...items.values()].slice(0, 200).map((x) => ({ ...x, accounts: [...x.accounts].join(', ') })) };
}
/** Only for the plays there are now, so a new one with the same name still shows up. */
export const dismissMissed = (type: string, title: string, on: boolean) => run('UPDATE plex_missed SET dismissed = ? WHERE type = ? AND title = ?', +on, type, title);

// Libraries that still use Plex's older agents name the ID inside `guid`, such as com.plexapp.agents.thetvdb://81189?lang=en
const oldGuid = (guid = ''): Ids => {
  const m = /^com\.plexapp\.agents\.(imdb|themoviedb|thetvdb):\/\/(tt\d+|\d+)/.exec(guid);
  return !m ? {} : m[1] === 'imdb' ? { imdb: m[2] } : m[1] === 'themoviedb' ? { tmdb: Number(m[2]) } : { tvdb: Number(m[2]) };
};

/** Records which titles the server holds. Only IDs count, so a home video is never taken for a film of the same name. */
export async function syncPlexLibrary(progress: (m: string) => void) {
  for (;;) {
    const conn = getSettings('plex');
    if (!conn.token) return { titles: 0 };
    const same = () => { const c = getSettings('plex'); return c.url === conn.url && c.token === conn.token && c.machineId === conn.machineId; };
    const found = new Map<number, string>();
    let read = 0;
    try {
      const { Directory = [] } = await plex<{ Directory?: { key: string; type: string }[] }>('/library/sections', conn);
      for (const d of Directory) {
        if (d.type !== 'movie' && d.type !== 'show') continue;
        for (let start = 0; ;) {
          const page = await plex<{ totalSize?: number; Metadata?: { ratingKey: string; guid?: string; Guid?: { id: string }[] }[] }>(
            `/library/sections/${encodeURIComponent(d.key)}/all?type=${d.type === 'movie' ? 1 : 2}&includeGuids=1&X-Plex-Container-Start=${start}&X-Plex-Container-Size=500`, conn, 60_000);
          const items = page.Metadata ?? [];
          for (const m of items) {
            const ids = m.Guid?.length ? guids(m.Guid) : oldGuid(m.guid);
            const id = Object.keys(ids).length ? matchTitle({ kind: d.type, ids }).row?.id : undefined;
            if (id && !found.has(id)) found.set(id, String(m.ratingKey));
          }
          start += items.length;
          read += items.length;
          progress(`Read ${read} titles`);
          if (!items.length || start >= (page.totalSize ?? 0)) break;
        }
      }
    } catch (e) {
      if (same()) throw e;
      continue;
    }
    if (!same()) continue; // another server was connected meanwhile
    tx(() => {
      run('DELETE FROM plex_library');
      for (const [id, key] of found) run('INSERT INTO plex_library SELECT id, ? FROM titles WHERE id = ?', key, id);
    });
    return { read, titles: found.size };
  }
}

export const plexKey = (titleId: number) =>
  (getSettings('plex').token ? get<{ rating_key: string }>('SELECT rating_key FROM plex_library WHERE title_id = ?', titleId)?.rating_key : undefined);

/** Where a title opens in Plex, for people who watch on this server. */
export function plexLink(titleId: number, user: { id: number; role: string }): string | null {
  const key = plexKey(titleId);
  const { machineId } = getSettings('plex');
  if (!key || !machineId || (user.role !== 'admin' && !get('SELECT 1 FROM plex_accounts WHERE user_id = ?', user.id))) return null;
  return `https://app.plex.tv/desktop/#!/server/${machineId}/details?key=${encodeURIComponent(`/library/metadata/${key}`)}`;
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
