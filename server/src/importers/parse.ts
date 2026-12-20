import { parse as parseCsv } from 'csv-parse/sync';
import { unzipSync } from 'fflate';
import path from 'node:path';
import type { Ids, Kind } from '../titles.ts';

export interface ImportItem {
  kind: Kind; ids: Ids; title?: string; year?: number; /** The latest year it can be from, when the year itself is missing. */ before?: number; season?: number; episode?: number;
  /** Seen. The date may be missing or unusable. */
  watched?: boolean; watchedAt?: string; rating?: number; ratedAt?: string; watchlistedAt?: string; followedAt?: string; droppedAt?: string;
  list?: string; unsupported?: string;
}
export interface Parsed { source: string; items: ImportItem[]; rules?: { name: string; kind: Kind; mode: string; rules: unknown; url: string | null }[] }
type Row = Record<string, string>;
type Files = Map<string, string>;

const MAX_ENTRY = 100 * 1024 * 1024;
const MAX_TOTAL = 400 * 1024 * 1024;

/** Turns an upload into named text files, unpacking zip archives within fixed size limits. */
export function unpack(filename: string, data: Buffer): Files {
  const out: Files = new Map();
  if (data.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') return out.set(path.basename(filename), decode(data));
  let total = 0;
  const entries = unzipSync(data, {
    filter: (f) => {
      if (!/\.(csv|json)$/i.test(f.name) || /(^|\/)(__MACOSX|deleted|orphaned)\//.test(f.name)) return false;
      total += f.originalSize;
      if (f.originalSize > MAX_ENTRY || total > MAX_TOTAL) throw new Error('The archive is too large once unpacked');
      return true;
    },
  });
  for (const [name, bytes] of Object.entries(entries)) {
    const base = path.posix.basename(name);
    out.set(out.has(base) ? name : base, decode(Buffer.from(bytes)));
  }
  return out;
}
const decode = (b: Buffer) => (b[0] === 0xff && b[1] === 0xfe ? b.toString('utf16le') : b.toString('utf8')).replace(/^\uFEFF/, '');

const csv = (text: string): Row[] => parseCsv(text, { columns: (h: string[]) => h.map((x) => x.trim()), skip_empty_lines: true, relax_column_count: true, relax_quotes: true, trim: true }) as Row[];
const header = (text: string) => { try { return (parseCsv(text.slice(0, 20_000).split(/\r?\n/)[0]!, { relax_quotes: true, trim: true }) as string[][])[0] ?? []; } catch { return []; } };

/** Dates without a zone are read as UTC; unusable ones become undefined. */
export function date(s: string | number | null | undefined): string | undefined {
  if (s === null || s === undefined || s === '') return undefined;
  const str = String(s).trim();
  if (/^\d{10}(\.\d+)?$/.test(str)) return new Date(Number(str) * 1000).toISOString();
  if (/^\d{13}$/.test(str)) return new Date(Number(str)).toISOString();
  const iso = str.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)\d*)?(Z|[+-]\d{2}:?\d{2})?/);
  const d = iso ? new Date(`${iso[1]}T${iso[2] ?? '12:00:00'}${iso[3] ?? 'Z'}`) : new Date(`${str} UTC`);
  const y = d.getUTCFullYear();
  return Number.isNaN(d.getTime()) || y < 1900 || y > 2100 ? undefined : d.toISOString();
}
const int = (s: unknown) => { const n = Number(s); return s !== '' && s !== null && s !== undefined && Number.isInteger(n) ? n : undefined; };
const rate = (s: unknown, scale = 1) => { const n = Math.round(Number(s) * scale); return s !== '' && s !== null && n >= 1 && n <= 10 ? n : undefined; };
const yes = (s: unknown) => /^(true|1|yes)$/i.test(String(s ?? ''));

// ---- IMDb ----
function imdbKind(t: string): Kind | 'episode' | undefined {
  const k = t.toLowerCase().replace(/[^a-z]/g, '');
  if (k === 'tvepisode') return 'episode';
  if (k === 'tvseries' || k === 'tvminiseries') return 'show';
  if (/game|podcast|music/.test(k)) return undefined;
  return 'movie';
}
function imdb(name: string, text: string): ImportItem[] {
  const rows = csv(text);
  const isList = rows.length > 0 && 'Position' in rows[0]!;
  const watchlist = isList && /watchlist/i.test(name);
  const listName = path.parse(name).name.replace(/[_-]+/g, ' ').trim();
  return rows.filter((r) => r.Const).map((r) => {
    const kind = imdbKind(r['Title Type'] ?? 'movie');
    const base = { kind: kind === 'show' ? ('show' as const) : ('movie' as const), ids: { imdb: r.Const }, title: r.Title, year: int(r.Year) };
    if (!kind || kind === 'episode') return { ...base, unsupported: kind ? 'Ratings for single episodes are not supported' : 'Not a movie or show' };
    const item: ImportItem = { ...base, rating: rate(r['Your Rating']), ratedAt: date(r['Date Rated']) };
    if (watchlist) item.watchlistedAt = date(r.Created) ?? new Date().toISOString();
    else if (isList) item.list = listName;
    return item;
  });
}

// ---- Trakt (archive, or the same documents fetched through its API) ----
const traktIds = (x: any): Ids => ({ imdb: x?.ids?.imdb, tmdb: x?.ids?.tmdb, tvdb: x?.ids?.tvdb });
const of = (kind: Kind, x: any) => ({ kind, ids: traktIds(x), title: x?.title as string, year: int(x?.year) });
export function trakt(docs: Map<string, any>): ImportItem[] {
  const out: ImportItem[] = [];
  const names = new Map<string, string>();
  const has = (p: RegExp) => [...docs.keys()].some((k) => p.test(k));
  for (const [f, d] of docs) if (/^lists-lists(-\d+)?\.json$/.test(f)) for (const l of d) names.set(String(l.ids?.trakt), l.name);
  const history = has(/^(watched-)?history(-\d+)?\.json$/);
  for (const [f, d] of docs) {
    if (!Array.isArray(d)) continue;
    const listId = f.match(/^lists-list-(\d+)-?(.*)\.json$/);
    for (const e of d) {
      const target = e.movie ? of('movie', e.movie) : e.show ? of('show', e.show) : undefined;
      if (!target) continue;
      if (/history/.test(f)) {
        const ep = e.episode ? { season: int(e.episode.season), episode: int(e.episode.number) } : {};
        if (e.movie || e.episode) out.push({ ...target, ...ep, watched: true, watchedAt: date(e.watched_at) });
      } else if (/^watched-movies/.test(f)) {
        if (!history) out.push({ ...target, watched: true, watchedAt: date(e.last_watched_at) });
      } else if (/^watched-shows/.test(f)) {
        if (!history) for (const s of e.seasons ?? []) for (const ep of s.episodes ?? []) out.push({ ...target, season: s.number, episode: ep.number, watched: true, watchedAt: date(ep.last_watched_at) });
      } else if (/^ratings-/.test(f)) {
        if (e.episode || e.season) out.push({ ...target, unsupported: 'Ratings for single seasons and episodes are not supported' });
        else out.push({ ...target, rating: rate(e.rating), ratedAt: date(e.rated_at) });
      } else if (/watchlist/.test(f)) out.push({ ...target, watchlistedAt: date(e.listed_at) ?? new Date().toISOString() });
      else if (/hidden.*dropped|dropped/.test(f)) out.push({ ...target, droppedAt: date(e.hidden_at) ?? new Date().toISOString() });
      else if (/favorites/.test(f)) out.push({ ...target, list: 'Trakt favorites' });
      else if (listId) out.push({ ...target, list: names.get(listId[1]!) ?? (listId[2]!.replace(/-/g, ' ') || `Trakt list ${listId[1]}`) });
    }
  }
  return out;
}
const isTrakt = (names: string[]) => names.some((n) => /^(watched-history|watched-movies|watched-shows|ratings-(movies|shows|episodes)|lists-watchlist|lists-lists|lists-list-\d+)(-\d+)?.*\.json$/.test(n));

// ---- TV Time (closed on 15 July 2026; this reads exports people saved before then) ----
function tvtime(files: Files): ImportItem[] {
  const out: ImportItem[] = [];
  const movies = new Map<string, { seen: boolean; later?: ImportItem }>();
  const v2 = [...files.values()].some((t) => { const h = header(t); return h.includes('s_id') && h.includes('key'); });
  for (const text of files.values()) {
    const h = header(text);
    if (h.includes('s_id') && h.includes('key')) {
      const rows = csv(text), since = new Map<string, number>(); // a show had started by the time it was first watched
      for (const r of rows) {
        const y = /^(re)?watch-episode/.test(r.key ?? '') ? Number(date(r.created_at || r.updated_at)?.slice(0, 4)) : 0;
        if (y) since.set(r.s_id!, Math.min(y, since.get(r.s_id!) ?? y));
      }
      for (const r of rows) {
        const show = { kind: 'show' as const, ids: { tvdb: int(r.s_id) }, title: r.series_name || undefined, before: since.get(r.s_id!) };
        const key = r.key ?? '';
        const season = int(r.season_number || r.s_no), episode = int(r.episode_number || r.ep_no);
        if (/^(re)?watch-episode/.test(key) || (!key && season !== undefined && episode !== undefined)) {
          if (season === undefined || episode === undefined) out.push({ ...show, unsupported: 'The episode number is missing' });
          else out.push({ ...show, season, episode, watched: true, watchedAt: date(r.created_at || r.updated_at) });
        } else if (key.startsWith('user-series')) {
          const at = date(r.created_at || r.updated_at) ?? new Date().toISOString();
          if (yes(r.is_archived)) out.push({ ...show, droppedAt: at });
          else if (yes(r.is_for_later)) out.push({ ...show, watchlistedAt: at });
          else if (yes(r.is_followed)) out.push({ ...show, followedAt: at });
        }
      }
    } else if (h.includes('movie_name')) {
      const rows = csv(text).filter((r) => r.movie_name);
      // Records from 2019 carry 0001-01-01 as the release date. Another record of the same film often has the real one.
      const yearOf = (r: Row) => { const y = int(r.release_date?.slice(0, 4)); return y && y >= 1870 ? y : undefined; };
      const known = new Map<string, Set<number>>(), latest = new Map<string, number>();
      for (const r of rows) {
        const y = yearOf(r);
        if (y) for (const k of [r.uuid, r.movie_name]) if (k) known.set(k, (known.get(k) ?? new Set()).add(y));
        // A film is out by the time it is watched. One saved for later can be up to two years away.
        const at = date(r.created_at || r.updated_at);
        const limit = at && Number(at.slice(0, 4)) + (/^(re)?watch$/.test(r.type ?? '') ? 0 : 2);
        if (limit) latest.set(r.movie_name!, Math.min(limit, latest.get(r.movie_name!) ?? limit));
      }
      const only = (k?: string) => { const s = k ? known.get(k) : undefined; return s?.size === 1 ? [...s][0] : undefined; };
      for (const r of rows) {
        const year = yearOf(r) ?? only(r.uuid) ?? only(r.movie_name);
        const base = { kind: 'movie' as const, ids: { imdb: r.imdb_id }, title: r.movie_name, year, ...(year ? {} : { before: latest.get(r.movie_name!) }) };
        const k = `${r.movie_name}|${year}`;
        const m = movies.get(k) ?? { seen: false };
        movies.set(k, m);
        if (r.type === 'watch' || r.type === 'rewatch') { m.seen = true; out.push({ ...base, watched: true, watchedAt: date(r.watch_date || r.updated_at || r.created_at) }); }
        else if (r.type === 'towatch' || r.type === 'follow') m.later ??= { ...base, watchlistedAt: date(r.created_at || r.updated_at) ?? new Date().toISOString() };
      }
    } else if (!v2 && h.includes('tv_show_name') && h.includes('episode_season_number')) {
      for (const r of csv(text)) out.push({ kind: 'show', ids: { tvdb: int(r.tv_show_id) }, title: r.tv_show_name, season: int(r.episode_season_number), episode: int(r.episode_number), watched: true, watchedAt: date(r.updated_at || r.created_at) });
    } else if (!v2 && h.includes('tv_show_name') && h.includes('active')) {
      for (const r of csv(text)) out.push({ kind: 'show', ids: { tvdb: int(r.tv_show_id) }, title: r.tv_show_name, [yes(r.archived) ? 'droppedAt' : 'followedAt']: date(r.created_at) ?? new Date().toISOString() });
    }
  }
  for (const m of movies.values()) if (!m.seen && m.later) out.push(m.later);
  return out;
}
const isTvTime = (h: string[]) => (h.includes('s_id') && h.includes('key')) || h.includes('movie_name') || (h.includes('tv_show_name') && (h.includes('episode_season_number') || h.includes('active')));

// ---- Letterboxd ----
function letterboxd(files: Files): ImportItem[] {
  const out: ImportItem[] = [];
  const dated = new Set<string>();
  const film = (r: Row) => ({ kind: 'movie' as const, ids: {}, title: r.Name, year: int(r.Year) });
  const id = (r: Row) => `${r.Name}|${r.Year}`;
  const sets = [...files].map(([n, t]) => ({ n: n.toLowerCase(), h: header(t), rows: csv(t) })).filter((f) => f.h.includes('Letterboxd URI') && f.h.includes('Name'));
  for (const f of sets) if (f.h.includes('Watched Date')) for (const r of f.rows) { dated.add(id(r)); out.push({ ...film(r), watched: true, watchedAt: date(r['Watched Date'] || r.Date) }); }
  for (const f of sets) {
    if (f.h.includes('Watched Date')) continue;
    for (const r of f.rows) {
      if (f.h.includes('Rating')) out.push({ ...film(r), rating: rate(r.Rating, 2), ratedAt: date(r.Date) });
      else if (f.n.includes('watchlist')) out.push({ ...film(r), watchlistedAt: date(r.Date) ?? new Date().toISOString() });
      else if (f.n.startsWith('watched') && !dated.has(id(r))) out.push({ ...film(r), watched: true, watchedAt: date(r.Date) });
    }
  }
  return out;
}

// ---- Simkl ----
function simkl(d: any): ImportItem[] {
  const out: ImportItem[] = [];
  for (const group of ['movies', 'shows', 'anime'] as const) {
    for (const e of d[group] ?? []) {
      const x = e.movie ?? e.show;
      if (!x) continue;
      const base = of(e.movie ? 'movie' : 'show', x);
      base.ids = { imdb: base.ids.imdb, tmdb: int(base.ids.tmdb), tvdb: int(base.ids.tvdb) };
      const at = date(e.added_to_watchlist_at) ?? new Date().toISOString();
      if (rate(e.user_rating)) out.push({ ...base, rating: rate(e.user_rating), ratedAt: date(e.user_rated_at) });
      if (e.status === 'plantowatch') out.push({ ...base, watchlistedAt: at });
      else if (e.status === 'dropped') out.push({ ...base, droppedAt: at });
      else if (e.movie && e.status === 'completed') out.push({ ...base, watched: true, watchedAt: date(e.last_watched_at) });
      else if (e.show) out.push({ ...base, followedAt: at });
      for (const s of e.seasons ?? []) for (const ep of s.episodes ?? []) out.push({ ...base, season: s.number, episode: ep.number, watched: true, watchedAt: date(ep.watched_at) ?? date(e.last_watched_at) });
    }
  }
  return out;
}

// ---- Curatarr's own export ----
const own = (i: any): ImportItem => ({
  kind: i.kind === 'show' ? 'show' : 'movie', ids: i.ids ?? {}, title: i.title, year: int(i.year), season: int(i.season), episode: int(i.episode),
  watched: !!i.watched, watchedAt: date(i.watchedAt), rating: rate(i.rating), ratedAt: date(i.ratedAt), watchlistedAt: date(i.watchlistedAt),
  followedAt: date(i.followedAt), droppedAt: date(i.droppedAt), list: typeof i.list === 'string' ? i.list.slice(0, 100) : undefined,
});

// ---- Plain CSV ----
function generic(text: string): ImportItem[] {
  return csv(text).map((raw) => {
    const r = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase().replace(/[^a-z]/g, ''), v])) as Row;
    const season = int(r.season), episode = int(r.episode);
    const kind: Kind = season !== undefined || /show|series|tv$/i.test(r.type ?? r.kind ?? '') ? 'show' : 'movie';
    return {
      kind, ids: { imdb: r.imdbid ?? r.imdb, tmdb: int(r.tmdbid ?? r.tmdb), tvdb: int(r.tvdbid ?? r.tvdb) }, title: r.title ?? r.name, year: int(r.year), season, episode,
      watched: !!date(r.watchedat ?? r.watched) || yes(r.watched), watchedAt: date(r.watchedat ?? r.watched), rating: rate(r.rating), ratedAt: date(r.ratedat), watchlistedAt: yes(r.watchlist) ? new Date().toISOString() : date(r.watchlistedat),
    };
  });
}

/** Works out where a file came from by its contents, so nobody has to rename or unpack anything. */
export function parseUpload(filename: string, data: Buffer): Parsed {
  const files = unpack(filename, data);
  const names = [...files.keys()];
  if (!names.length) throw new Error('The archive holds no CSV or JSON files');
  const result = (source: string, items: ImportItem[]): Parsed => {
    if (!items.length) throw new Error(`This looks like a ${source} export, but it holds nothing to import`);
    return { source, items };
  };
  const parseJson = (n: string) => { try { return JSON.parse(files.get(n)!); } catch { throw new Error(`${n} is not valid JSON`); } };
  if (isTrakt(names)) return result('Trakt', trakt(new Map(names.filter((n) => n.endsWith('.json')).map((n) => [n, parseJson(n)]))));
  const heads = [...files].map(([n, t]) => [n, /\.json$/i.test(n) ? [] : header(t)] as const);
  if (heads.some(([, h]) => isTvTime(h))) return result('TV Time', tvtime(files));
  if (heads.some(([, h]) => h.includes('Letterboxd URI'))) return result('Letterboxd', letterboxd(files));
  const imdbFiles = heads.filter(([, h]) => h.includes('Const'));
  if (imdbFiles.length) return result('IMDb', imdbFiles.flatMap(([n]) => imdb(n, files.get(n)!)));
  for (const n of names.filter((x) => /\.json$/i.test(x))) {
    const d = parseJson(n);
    if (d?.format === 'curatarr') return { ...result('Curatarr', (d.items as any[]).map(own)), rules: Array.isArray(d.rules) ? d.rules : [] };
    if (Array.isArray(d?.movies) || Array.isArray(d?.shows) || Array.isArray(d?.anime)) return result('Simkl', simkl(d));
    // A single file taken out of a Trakt archive and renamed.
    if (Array.isArray(d) && (d[0]?.movie || d[0]?.show)) return result('Trakt', trakt(new Map([[d[0].watched_at ? 'history.json' : d[0].rated_at ? 'ratings-all.json' : 'lists-watchlist.json', d]])));
  }
  const plain = heads.find(([, h]) => h.some((x) => /^(imdb|tmdb|tvdb)([ _]?id)?$|^(title|name)$/i.test(x)));
  if (plain) return result('CSV', generic(files.get(plain[0])!));
  throw new Error('This file was not recognised. Supported: IMDb, Trakt, TV Time, Letterboxd and Simkl exports, or a CSV with an imdb_id or title column.');
}
