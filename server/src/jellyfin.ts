import { all, get, run, tx } from './db.ts';
import { enqueue } from './jobs.ts';
import { errText, log } from './log.ts';
import { HttpError, json } from './net.ts';
import { getRaw, getSettings, setRaw } from './settings.ts';
import { ensureEpisode, matchTitle, resolveTitle, type Ids, type Title } from './titles.ts';
import { addPlay } from './tracking.ts';

/**
 * Jellyfin keeps no list of plays, only when each person last watched each item. So what was read is remembered in `jellyfin_seen`,
 * and only a new date counts as a new viewing. The date moves along while something plays, and an item watched before stays marked as
 * watched even when somebody starts it again and gives up. So a repeat only counts once it was played to the end.
 */
type Conn = { url: string; token: string };
interface Item {
  Id: string; Name?: string; Type: string; ProductionYear?: number; ProviderIds?: Record<string, string | null>; CriticRating?: number;
  SeriesId?: string; SeriesName?: string; ParentIndexNumber?: number; IndexNumber?: number; IndexNumberEnd?: number; RunTimeTicks?: number; UserData?: { LastPlayedDate?: string; PlaybackPositionTicks?: number; PlayCount?: number };
}
interface Page { Items?: Item[]; TotalRecordCount?: number }
const DAY = 86400_000;

export async function jellyfin<T = any>(path: string, query: Record<string, string | number | boolean> = {}, conn: Conn = getSettings('jellyfin'), timeout = 30_000): Promise<T> {
  const q = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
  try {
    return await json<T>(`${conn.url.replace(/\/+$/, '')}${path}${q.size ? `?${q}` : ''}`, { headers: { Authorization: `MediaBrowser Token="${encodeURIComponent(conn.token)}"` }, timeout });
  } catch (e) {
    if (e instanceof HttpError && (e.status === 401 || e.status === 403)) throw new HttpError(e.status, 'Jellyfin rejected the API key');
    throw e;
  }
}
const items = (query: Record<string, string | number | boolean>, conn?: Conn, timeout?: number) =>
  jellyfin<Page>('/Items', { recursive: true, fields: 'ProviderIds', enableImages: false, ...query }, conn, timeout);

export async function testJellyfin(conn: Conn) {
  const s = await jellyfin<{ Id?: string; ServerName?: string }>('/System/Info', {}, conn, 10_000);
  if (!s?.Id) throw new Error('That address did not answer like a Jellyfin server');
  return { name: s.ServerName || 'Jellyfin', serverId: s.Id };
}

/** `owner` is who connects the server. They are matched to the account with their name, or to the only one there is. */
export async function syncJellyfinAccounts(owner?: { id: number; username: string }) {
  const users = (await jellyfin<{ Id: string; Name: string }[]>('/Users')).filter((u) => u.Id && u.Name);
  const mine = owner && (users.find((u) => u.Name.toLowerCase() === owner.username.toLowerCase()) ?? (users.length === 1 ? users[0] : undefined));
  for (const u of users) run('INSERT INTO jellyfin_accounts VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET name = excluded.name', u.Id, u.Name, u === mine ? owner!.id : null);
}

function idsOf(p: Item['ProviderIds']): Ids {
  const ids: Ids = {};
  for (const [k, v] of Object.entries(p ?? {})) {
    const name = k.toLowerCase();
    if (name === 'imdb' && /^tt\d+$/.test(v ?? '')) ids.imdb = v!;
    else if ((name === 'tmdb' || name === 'tvdb') && /^\d+$/.test(v ?? '')) ids[name] = Number(v);
  }
  return ids;
}

type Shows = Map<string, Item | null>;
/** The IDs on an episode are the episode's own, so its show is looked up too, many at a time. */
async function loadShows(episodes: Item[], shows: Shows) {
  const want = [...new Set(episodes.flatMap((m) => (m.Type === 'Episode' && m.SeriesId && !shows.has(m.SeriesId) ? [m.SeriesId] : [])))];
  for (let i = 0; i < want.length; i += 50) {
    const ask = want.slice(i, i + 50);
    for (const id of ask) shows.set(id, null);
    for (const s of (await items({ ids: ask.join(','), enableUserData: false })).Items ?? []) shows.set(s.Id, s);
  }
}
/** The title, and the episodes a file holds: one file can be a double episode. */
function resolveItem(m: Item, shows: Shows): { title: Title; episodes: (number | null)[] } | undefined {
  if (m.Type === 'Movie') {
    const title = resolveTitle({ kind: 'movie', ids: idsOf(m.ProviderIds), title: m.Name, year: m.ProductionYear });
    return title && { title, episodes: [null] };
  }
  const season = m.ParentIndexNumber, first = m.IndexNumber;
  if (season == null || first == null) return undefined;
  const show = m.SeriesId ? shows.get(m.SeriesId) : null, ids = idsOf(m.ProviderIds);
  const title = resolveTitle({ kind: 'show', ids: idsOf(show?.ProviderIds), title: m.SeriesName, year: show?.ProductionYear })
    ?? get<Title>('SELECT t.* FROM episodes e JOIN titles t ON t.id = e.title_id WHERE e.tvdb_id = ? OR e.imdb_id = ? LIMIT 1', ids.tvdb ?? -1, ids.imdb ?? '-');
  const last = Math.min(Math.max(first, m.IndexNumberEnd ?? first), first + 9);
  return title && { title, episodes: Array.from({ length: last - first + 1 }, (_, i) => ensureEpisode(title.id, season, first + i)) };
}

type Sitting = { start: number; stop?: number };
const plain = (id: string) => id.replaceAll('-', '').toLowerCase();
/** When each person started and stopped each item, from the server's activity log. Without a log, every repeat counts. */
async function sittings(since: number) {
  const out = new Map<string, Sitting[]>();
  try {
    const events: { Type: string; ItemId?: string; UserId: string; Date: string }[] = [];
    for (let start = 0; start < 20_000;) {
      const page = await jellyfin<{ Items?: typeof events; TotalRecordCount?: number }>('/System/ActivityLog/Entries', { minDate: new Date(since).toISOString(), hasUserId: true, startIndex: start, limit: 1000 });
      const rows = page.Items ?? [];
      events.push(...rows);
      start += rows.length;
      if (!rows.length || start >= (page.TotalRecordCount ?? 0)) break;
    }
    for (const e of events.filter((e) => e.ItemId && e.Type.startsWith('VideoPlayback')).sort((a, b) => Date.parse(a.Date) - Date.parse(b.Date))) {
      const key = `${plain(e.UserId)} ${plain(e.ItemId!)}`, list = out.get(key) ?? [], at = Date.parse(e.Date), last = list.at(-1);
      out.set(key, list);
      if (e.Type === 'VideoPlayback') list.push({ start: at });
      else if (e.Type === 'VideoPlaybackStopped' && last && !last.stop) last.stop = at;
    }
  } catch (e) { log.warn('Could not read the activity log of Jellyfin', { error: errText(e) }); }
  return out;
}
/** What became of a repeat that has no position left. Jellyfin also forgets the position when somebody stops in the first 5%. */
function repeated(list: Sitting[], runtime: number): 'watched' | 'playing' | 'left' {
  const last = list.at(-1);
  if (!last) return 'watched'; // marked by hand
  if (!last.stop && Date.now() - last.start < DAY / 2) return 'playing';
  return list.reduce((n, s) => n + (s.stop ?? s.start + DAY) - s.start, 0) < runtime * 0.05 ? 'left' : 'watched';
}

let rereads = 0;
/**
 * Reads everything again from the chosen starting point. A sync that is already running starts over, so it cannot skip what changed.
 * Only for the accounts in `forget` does what was read before count again. For others, a viewing somebody moved to another day stays there.
 */
export function rereadJellyfin(forget: string[] | 'all' = []) {
  rereads++;
  if (forget === 'all') run('DELETE FROM jellyfin_seen');
  else for (const id of forget) run('DELETE FROM jellyfin_seen WHERE account_id = ?', id);
  setRaw('jellyfinRead', {});
  if (getSettings('jellyfin').token) enqueue('jellyfin.sync');
}

export async function syncJellyfin(progress: (m: string) => void) {
  for (;;) {
    const at = rereads;
    try {
      const r = await readPlayed(progress, () => at !== rereads);
      if (r) return r;
    } catch (e) {
      if (at === rereads) throw e;
    }
  }
}

/**
 * Newest first, and usually only as far back as the last time. Once a day it reads to the end, because an item can also be marked as
 * watched with a date in the past. Returns nothing if `changed` became true on the way.
 */
async function readPlayed(progress: (m: string) => void, changed: () => boolean) {
  const { from, token } = getSettings('jellyfin');
  if (!token) return { read: 0, added: 0, unmatched: 0 };
  await syncJellyfinAccounts();
  if (changed()) return undefined;
  const last = getRaw<{ at?: number; full?: number }>('jellyfinRead') ?? {}, started = Date.now();
  const full = !last.at || !last.full || started - last.full > DAY, until = last.at! - DAY;
  if (!last.at) run('DELETE FROM jellyfin_missed WHERE dismissed = 0');
  const shows: Shows = new Map();
  const saw = (account: string, item: string, played: string) => run('INSERT INTO jellyfin_seen VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET played_at = excluded.played_at', account, item, played);
  let read = 0, added = 0, unmatched = 0, logged: Awaited<ReturnType<typeof sittings>> | undefined;
  for (const a of all<{ account_id: string; user_id: number }>('SELECT account_id, user_id FROM jellyfin_accounts WHERE user_id IS NOT NULL')) {
    const seen = new Map(all<{ item_id: string; played_at: string }>('SELECT item_id, played_at FROM jellyfin_seen WHERE account_id = ?', a.account_id).map((r) => [r.item_id, r.played_at]));
    for (let start = 0; ;) {
      const page = await items({ userId: a.account_id, includeItemTypes: 'Movie,Episode', filters: 'IsPlayed', sortBy: 'DatePlayed', sortOrder: 'Descending', startIndex: start, limit: 200 });
      const rows = (page.Items ?? []).map((m) => ({ m, played: m.UserData?.LastPlayedDate ?? '', at: Date.parse(m.UserData?.LastPlayedDate ?? '') }));
      const fresh = rows.filter((r) => r.at && r.at >= from * 1000 && seen.get(r.m.Id) !== r.played);
      await loadShows(fresh.map((r) => r.m), shows);
      // With a starting point, what was watched before it was never read, so there the number of plays tells.
      const again = new Set(fresh.filter(({ m }) => seen.has(m.Id) || (from > 0 && (m.UserData!.PlayCount ?? 0) > 1)));
      const before = (m: Item) => Date.parse(seen.get(m.Id) ?? '') || from * 1000;
      const unsure = [...again].filter((r) => !r.m.UserData!.PlaybackPositionTicks && Date.now() - r.at < 30 * DAY);
      if (unsure.length) logged ??= await sittings(Math.max(Date.now() - 30 * DAY, Math.min(...unsure.map((r) => before(r.m)))));
      if (changed()) return undefined;
      tx(() => {
        for (const r of fresh) {
          const { m, played, at } = r;
          if ((again.has(r) || from > 0) && m.UserData!.PlaybackPositionTicks) continue; // under way, or left halfway
          const how = unsure.includes(r) ? repeated((logged!.get(`${plain(a.account_id)} ${plain(m.Id)}`) ?? []).filter((s) => !s.stop || s.stop > before(m)), (m.RunTimeTicks ?? 0) / 10_000) : 'watched';
          if (how === 'playing') continue;
          if (how === 'left') { saw(a.account_id, m.Id, played); continue; }
          read++;
          const hit = resolveItem(m, shows), episode = m.Type === 'Episode';
          const missed = [a.account_id, episode ? 'episode' : 'movie', (episode ? m.SeriesName : undefined) ?? m.Name ?? 'Unknown', m.ParentIndexNumber ?? null, m.IndexNumber ?? null, Math.floor(at / 1000)];
          if (!hit) { unmatched++; run('INSERT INTO jellyfin_missed (account_id, type, title, season, number, viewed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', ...missed); continue; }
          run('DELETE FROM jellyfin_missed WHERE account_id = ? AND type = ? AND title = ? AND season IS ? AND number IS ? AND viewed_at = ?', ...missed);
          for (const episodeId of hit.episodes) if (addPlay({ userId: a.user_id, titleId: hit.title.id, episodeId, at: new Date(at).toISOString(), source: 'jellyfin' })) added++;
          saw(a.account_id, m.Id, played);
        }
      });
      start += rows.length;
      progress(`Read ${start} watched items`);
      if (!rows.length || start >= (page.TotalRecordCount ?? 0) || (!full && rows.some((r) => r.at < until))) break;
    }
  }
  setRaw('jellyfinRead', { at: started, full: full ? started : last.full });
  return { read, added, unmatched };
}

/** Records which titles the server holds. Only IDs count, so a home video is never taken for a film of the same name. */
export async function syncJellyfinLibrary(progress: (m: string) => void) {
  for (;;) {
    const conn = getSettings('jellyfin');
    if (!conn.token) return { titles: 0 };
    const same = () => { const c = getSettings('jellyfin'); return c.url === conn.url && c.token === conn.token && c.serverId === conn.serverId; };
    const found = new Map<number, string>();
    let read = 0;
    try {
      for (;;) {
        const page = await items({ includeItemTypes: 'Movie,Series', enableUserData: false, sortBy: 'DateCreated,SortName', startIndex: read, limit: 500 }, conn, 60_000), rows = page.Items ?? [];
        for (const m of rows) {
          const ids = idsOf(m.ProviderIds), id = Object.keys(ids).length ? matchTitle({ kind: m.Type === 'Movie' ? 'movie' : 'show', ids }).row?.id : undefined;
          if (id && !found.has(id)) found.set(id, m.Id);
        }
        read += rows.length;
        progress(`Read ${read} titles`);
        if (!rows.length || read >= (page.TotalRecordCount ?? 0)) break;
      }
    } catch (e) {
      if (same()) throw e;
      continue;
    }
    if (!same()) continue; // another server was connected meanwhile
    tx(() => {
      run('DELETE FROM jellyfin_library');
      for (const [id, item] of found) run('INSERT INTO jellyfin_library SELECT id, ? FROM titles WHERE id = ?', item, id);
    });
    return { read, titles: found.size };
  }
}

export const jellyfinKey = (titleId: number) =>
  (getSettings('jellyfin').token ? get<{ item_id: string }>('SELECT item_id FROM jellyfin_library WHERE title_id = ?', titleId)?.item_id : undefined);

/** Jellyfin's critic score is the one from Rotten Tomatoes. */
export async function jellyfinCritics(item: string) {
  return (await items({ ids: item, enableUserData: false }, undefined, 6000)).Items?.[0]?.CriticRating;
}

/** Where a title opens in Jellyfin, for people who watch on this server. */
export function jellyfinLink(titleId: number, user: { id: number; role: string }): string | null {
  const key = jellyfinKey(titleId), { url, webUrl, serverId } = getSettings('jellyfin');
  if (!key || (user.role !== 'admin' && !get('SELECT 1 FROM jellyfin_accounts WHERE user_id = ?', user.id))) return null;
  return `${(webUrl || url).replace(/\/+$/, '')}/web/#/details?${new URLSearchParams({ id: key, serverId })}`;
}
