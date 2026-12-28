import { AppError } from './auth.ts';
import { decrypt } from './crypto.ts';
import { all, get, now, run, tx } from './db.ts';
import { errText, log } from './log.ts';
import { HttpError, json } from './net.ts';
import { resolveTitle, type Kind, type Title } from './titles.ts';

export interface Instance {
  id: number; type: 'sonarr' | 'radarr'; name: string; url: string; web_url: string; api_key: string; quality_profile_id: number | null; root_folder: string | null;
  monitored: number; search_on_add: number; minimum_availability: string; tags: string; enabled: number; synced_at: string | null; error: string | null;
}
type Conn = Pick<Instance, 'url' | 'api_key' | 'type'>;

export const kindOf = (i: { type: string }): Kind => (i.type === 'radarr' ? 'movie' : 'show');
export const instances = (kind?: Kind) =>
  all<Instance>('SELECT * FROM arr_instances WHERE enabled = 1 ORDER BY id').filter((i) => !kind || kindOf(i) === kind);

export async function call<T = any>(i: Conn, path: string, body?: unknown, timeout = 30_000): Promise<T> {
  try {
    return await json<T>(`${i.url.replace(/\/+$/, '')}/api/v3${path}`, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, timeout, retries: body ? 0 : 1,
      headers: { 'X-Api-Key': decrypt(i.api_key), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    });
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) throw new HttpError(401, 'The API key was rejected');
    throw e;
  }
}

export async function testInstance(i: Conn) {
  const s = await call<{ appName?: string; version?: string }>(i, '/system/status', undefined, 10_000);
  const want = i.type === 'radarr' ? 'Radarr' : 'Sonarr';
  if (s.appName && s.appName !== want) throw new AppError(400, `That address belongs to ${s.appName}, not ${want}`);
  const [profiles, folders, tags] = await Promise.all([
    call<{ id: number; name: string }[]>(i, '/qualityprofile'), call<{ path: string; freeSpace?: number }[]>(i, '/rootfolder'), call<{ id: number; label: string }[]>(i, '/tag'),
  ]);
  return {
    version: s.version ?? 'unknown', profiles: profiles.map((p) => ({ id: p.id, name: p.name })),
    rootFolders: folders.map((f) => ({ path: f.path, freeSpace: f.freeSpace ?? null })), tags: tags.map((t) => ({ id: t.id, label: t.label })),
  };
}

/** What each app holds of a title. Only administrators can use Sonarr and Radarr, so only they get the links. */
export const copiesOf = (titleId: number, isAdmin: boolean) => all<any>('SELECT i.id, i.name, i.type, i.url, i.web_url, l.slug, l.has_file, l.monitored FROM arr_library l JOIN arr_instances i ON i.id = l.instance_id WHERE l.title_id = ? ORDER BY i.id', titleId)
  .map((r) => ({ id: r.id, name: r.name, hasFile: r.has_file, monitored: r.monitored, link: isAdmin && r.slug ? `${(r.web_url || r.url).replace(/\/+$/, '')}/${r.type === 'radarr' ? 'movie' : 'series'}/${encodeURIComponent(r.slug)}` : null }));

const posterOf = (r: any): string | null => r.images?.find((x: any) => x.coverType === 'poster')?.remoteUrl ?? r.remotePoster ?? null;

/** Mirrors what an instance already has, so lists can leave it out. */
export async function pullLibrary(i: Instance) {
  const items = await call<any[]>(i, i.type === 'radarr' ? '/movie' : '/series', undefined, 120_000);
  if (!Array.isArray(items)) throw new Error('Unexpected answer when reading the library');
  tx(() => {
    const keep = new Set<number>();
    for (const r of items) {
      const t = resolveTitle({
        kind: kindOf(i), ids: { imdb: r.imdbId, tmdb: r.tmdbId, tvdb: r.tvdbId }, title: r.title, year: r.year || null, poster: posterOf(r), overview: r.overview || null, runtime: r.runtime || null,
      });
      if (!t) continue;
      // The instance is the authority on the IDs it uses itself.
      if (i.type === 'sonarr' && r.tvdbId && t.tvdb_id !== r.tvdbId) run('UPDATE titles SET tvdb_id = ? WHERE id = ?', r.tvdbId, t.id);
      if (i.type === 'radarr' && r.tmdbId && t.tmdb_id !== r.tmdbId) run('UPDATE titles SET tmdb_id = ? WHERE id = ?', r.tmdbId, t.id);
      keep.add(t.id);
      const has = i.type === 'radarr' ? !!r.hasFile : (r.statistics?.episodeFileCount ?? 0) > 0;
      run(`INSERT INTO arr_library VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET arr_id = excluded.arr_id, slug = excluded.slug, has_file = excluded.has_file, monitored = excluded.monitored`,
        i.id, t.id, r.id, r.titleSlug ?? null, +has, +!!r.monitored);
    }
    for (const row of all<{ title_id: number }>('SELECT title_id FROM arr_library WHERE instance_id = ?', i.id)) {
      if (!keep.has(row.title_id)) run('DELETE FROM arr_library WHERE instance_id = ? AND title_id = ?', i.id, row.title_id);
    }
    run('UPDATE arr_instances SET synced_at = ?, error = NULL WHERE id = ?', now(), i.id);
  });
  return items.length;
}

/** Asks Sonarr or Radarr to identify a title. They carry their own metadata service, so no extra API key is needed. */
export async function lookup(i: Instance, t: Title, timeout = 15_000): Promise<any | undefined> {
  const paths = i.type === 'radarr'
    ? [t.tmdb_id && `/movie/lookup/tmdb?tmdbId=${t.tmdb_id}`, t.imdb_id && `/movie/lookup/imdb?imdbId=${t.imdb_id}`]
    : [t.tvdb_id && `/series/lookup?term=${encodeURIComponent(`tvdb:${t.tvdb_id}`)}`, t.imdb_id && `/series/lookup?term=${encodeURIComponent(`imdb:${t.imdb_id}`)}`];
  for (const p of paths) {
    if (!p) continue;
    try {
      const r = await call<any>(i, p, undefined, timeout);
      const hit = Array.isArray(r) ? r[0] : r;
      if (hit && (i.type === 'radarr' ? hit.tmdbId : hit.tvdbId)) return hit;
    } catch (e) {
      if (e instanceof HttpError && (e.status === 0 || e.status === 401)) throw e;
    }
  }
  return undefined;
}

export const rememberLookup = (t: Title, hit: any) =>
  run('UPDATE titles SET poster_url = coalesce(?, poster_url), overview = coalesce(?, overview), tmdb_id = coalesce(tmdb_id, ?), tvdb_id = coalesce(tvdb_id, ?) WHERE id = ?',
    posterOf(hit), hit.overview || null, hit.tmdbId || null, t.kind === 'show' ? hit.tvdbId || null : null, t.id);

export async function addToInstance(i: Instance, t: Title) {
  if (!i.root_folder || !i.quality_profile_id) throw new AppError(400, `Choose a root folder and quality profile for ${i.name} first`);
  const hit = await lookup(i, t);
  if (!hit) throw new AppError(404, `${i.name} could not identify "${t.title}"`);
  rememberLookup(t, hit);
  const base = { ...hit, qualityProfileId: i.quality_profile_id, rootFolderPath: i.root_folder, monitored: !!i.monitored, tags: JSON.parse(i.tags) };
  if (hit.id) return hit; // already there
  return i.type === 'radarr'
    ? call(i, '/movie', { ...base, minimumAvailability: i.minimum_availability, addOptions: { searchForMovie: !!i.search_on_add } }, 60_000)
    : call(i, '/series', { ...base, seasonFolder: true, addOptions: { monitor: i.monitored ? 'all' : 'none', searchForMissingEpisodes: !!i.search_on_add, searchForCutoffUnmetEpisodes: false } }, 60_000);
}

export function recordPush(instanceId: number, titleId: number, listId: number | null, error: string | null) {
  run(`INSERT INTO arr_pushes VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO UPDATE SET list_id = excluded.list_id, status = excluded.status, error = excluded.error, attempts = attempts + 1, pushed_at = excluded.pushed_at`,
    instanceId, titleId, listId, error ? 'failed' : 'added', error, now());
}

async function exclusions(i: Instance): Promise<Set<number>> {
  try {
    const rows = await call<any[]>(i, i.type === 'radarr' ? '/exclusions' : '/importlistexclusion');
    return new Set(rows.map((r) => Number(i.type === 'radarr' ? r.tmdbId : r.tvdbId)));
  } catch (e) {
    throw new Error(`Could not read the exclusion list, so nothing was added: ${errText(e)}`);
  }
}

/** Adds list items an instance does not have. Anything added once is never added again, so deletions stick. */
async function pushLists(i: Instance) {
  const targets = all<{ list_id: number; max_per_run: number; name: string }>('SELECT lt.*, l.name FROM list_targets lt JOIN lists l ON l.id = lt.list_id WHERE lt.instance_id = ? AND l.kind = ?', i.id, kindOf(i));
  if (!targets.length) return { added: 0, failed: 0 };
  const excluded = await exclusions(i);
  let added = 0, failed = 0;
  for (const target of targets) {
    const items = all<Title>(
      `SELECT t.* FROM list_items li JOIN titles t ON t.id = li.title_id WHERE li.list_id = ?
       AND NOT EXISTS (SELECT 1 FROM arr_library a WHERE a.instance_id = ? AND a.title_id = t.id)
       AND NOT EXISTS (SELECT 1 FROM arr_pushes p WHERE p.instance_id = ? AND p.title_id = t.id AND (p.status = 'added' OR p.attempts >= 5 OR p.pushed_at > ?))
       ORDER BY li.position`, target.list_id, i.id, i.id, new Date(Date.now() - 20 * 3600_000).toISOString());
    let n = 0;
    for (const t of items) {
      if (n >= target.max_per_run) break;
      const extId = i.type === 'radarr' ? t.tmdb_id : t.tvdb_id;
      if (extId && excluded.has(extId)) continue;
      n++;
      try {
        await addToInstance(i, t);
        recordPush(i.id, t.id, target.list_id, null);
        added++;
      } catch (e) {
        if (e instanceof HttpError && (e.status === 0 || e.status === 401)) throw e;
        const msg = errText(e);
        const already = /already been added|AlreadyExists|ExistsValidator/i.test(msg);
        recordPush(i.id, t.id, target.list_id, already ? null : msg);
        if (!already) { failed++; log.warn('Could not add a title', { instance: i.name, title: t.title, error: msg }); }
      }
    }
  }
  return { added, failed };
}

export async function syncArr(progress: (m: string) => void) {
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const i of instances()) {
    try {
      progress(`Reading ${i.name}`);
      const library = await pullLibrary(i);
      progress(`Sending lists to ${i.name}`);
      const pushed = await pushLists(i);
      if (pushed.added) await pullLibrary(i);
      out[i.name] = { library, ...pushed };
    } catch (e) {
      const msg = errText(e);
      run('UPDATE arr_instances SET error = ? WHERE id = ?', msg, i.id);
      errors.push(`${i.name}: ${msg}`);
    }
  }
  if (errors.length) throw new Error(errors.join('; '));
  return out;
}
export const getInstance = (id: number) => {
  const i = get<Instance>('SELECT * FROM arr_instances WHERE id = ?', id);
  if (!i) throw new AppError(404, 'That instance does not exist');
  return i;
};
