import type { Db } from './db.ts';
import { all, get, run } from './db.ts';

export type Kind = 'movie' | 'show';
export interface Title {
  id: number; kind: Kind; type: string; imdb_id: string | null; tmdb_id: number | null; tvdb_id: number | null; tvmaze_id: number | null;
  title: string; original_title: string | null; norm: string; year: number | null; end_year: number | null; runtime: number | null;
  genres: string; languages: string; countries: string; rating: number | null; votes: number; weighted: number; trend: number;
  status: string | null; overview: string | null; poster_url: string | null; poster_checked_at: string | null;
  meta_source: string | null; meta_refreshed_at: string | null;
}
export interface Ids { imdb?: string | null; tmdb?: number | null; tvdb?: number | null }

/** Comparison form of a title: no accents, case, punctuation or spacing. Keeps non-Latin scripts. */
export const norm = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, '') || s.trim().toLowerCase();

export const cleanIds = (i: Ids): Ids => ({
  imdb: typeof i.imdb === 'string' && /^tt\d{5,}$/.test(i.imdb) ? i.imdb : undefined,
  tmdb: Number.isInteger(Number(i.tmdb)) && Number(i.tmdb) > 0 ? Number(i.tmdb) : undefined,
  tvdb: Number.isInteger(Number(i.tvdb)) && Number(i.tvdb) > 0 ? Number(i.tvdb) : undefined,
});

export function findByIds(kind: Kind, ids: Ids): Title | undefined {
  return (
    (ids.imdb ? get<Title>('SELECT * FROM titles WHERE imdb_id = ? AND kind = ?', ids.imdb, kind) : undefined) ??
    (ids.tvdb && kind === 'show' ? get<Title>('SELECT * FROM titles WHERE tvdb_id = ? AND kind = ? ORDER BY votes DESC', ids.tvdb, kind) : undefined) ??
    (ids.tmdb ? get<Title>('SELECT * FROM titles WHERE tmdb_id = ? AND kind = ? ORDER BY votes DESC', ids.tmdb, kind) : undefined)
  );
}

/**
 * Finds the best title with this name. `sure` is false when others fit almost as well: without a year, or with several
 * from the same year, one has to be far better known than the next. `before` is the latest year it can be from.
 */
function byName(kind: Kind, name: string, year?: number | null, before?: number): { row: Title; sure: boolean; dated: boolean } | undefined {
  const m = name.match(/^(.*\S)\s*\((\d{4})\)$/);
  const y = year ?? (m ? Number(m[2]) : undefined);
  const keys = [...new Set([norm(name), ...(m ? [norm(m[1]!)] : [])])];
  const marks = keys.map(() => '?').join(',');
  const all_ = all<Title>(
    `SELECT * FROM titles WHERE norm IN (${marks}) AND kind = ? UNION SELECT * FROM titles WHERE norm_original IN (${marks}) AND norm_original IS NOT NULL AND kind = ? ORDER BY votes DESC LIMIT 50`,
    ...keys, kind, ...keys, kind);
  const near = (d: number) => all_.filter((r) => r.year !== null && Math.abs(r.year - y!) <= d);
  const rows = y ? (near(0).length ? near(0) : near(1)) : all_.filter((r) => !before || r.year === null || r.year <= before);
  if (!rows.length) return undefined;
  const sure = rows.length === 1 || rows[0]!.votes > 5 * rows[1]!.votes;
  // "What/If" and "What If...?" compare as equal, so a title written the same way goes before a better known one.
  const plain = (s: string) => s.toLowerCase().replace(/\s/g, '');
  const same = rows.filter((r) => plain(r.title) === plain(name));
  return { row: same[0] ?? rows[0]!, sure: sure && (!same.length || same[0] === rows[0]), dated: !!y };
}
/** Matches on name, and year when known. Ambiguous names without a year need one clear favourite. */
export function findByName(kind: Kind, name: string, year?: number | null): Title | undefined {
  const hit = byName(kind, name, year);
  return hit && (hit.dated || hit.sure) ? hit.row : undefined;
}

export interface TitleInput { kind: Kind; ids: Ids; title?: string | null; year?: number | null; poster?: string | null; overview?: string | null; runtime?: number | null;
  /** The latest year it can be from, such as the year it was watched. */
  before?: number;
  /** Also return a doubtful name match, marked as a guess. For imports, where somebody looks at the result. */
  guess?: boolean;
}

/** Values come from files and other servers, so their types are not a given. */
const tidy = <T extends TitleInput>(input: T) => ({ ...input, title: typeof input.title === 'string' ? input.title.slice(0, 500) : undefined, year: Number.isInteger(input.year) && input.year! >= 1870 ? input.year : undefined });

/** Looks a title up without changing anything. `how` tells a certain match from a guess by name. */
export function matchTitle(input: TitleInput): { row?: Title; how: 'id' | 'name' | 'guess' | 'new' | 'none' } {
  const t = tidy(input);
  const ids = cleanIds(t.ids);
  const hasId = !!(ids.imdb || ids.tmdb || (ids.tvdb && t.kind === 'show'));
  const row = findByIds(t.kind, ids);
  if (row) return { row, how: 'id' };
  if (t.title) {
    const named = byName(t.kind, t.title, t.year, t.before);
    const hit = named && (named.sure || named.dated || (t.guess && !hasId)) ? named.row : undefined;
    // A name match that carries a different ID is a different title.
    const conflict = hit && ((ids.imdb && hit.imdb_id && ids.imdb !== hit.imdb_id)
      || (ids.tmdb && hit.tmdb_id && ids.tmdb !== hit.tmdb_id) || (t.kind === 'show' && ids.tvdb && hit.tvdb_id && ids.tvdb !== hit.tvdb_id));
    if (hit && !conflict) return { row: hit, how: t.guess && !hasId && !named!.sure ? 'guess' : 'name' };
  }
  return { how: hasId && t.title && !(ids.imdb && get('SELECT 1 FROM titles WHERE imdb_id = ?', ids.imdb)) ? 'new' : 'none' };
}

/** Finds a title, or records a new one when the source gave an ID we do not have yet. */
export function resolveTitle(input: TitleInput): Title | undefined {
  const t = tidy(input);
  const ids = cleanIds(t.ids);
  const { row, how } = matchTitle(input);
  if (row) {
    if ((ids.imdb && !row.imdb_id) || (ids.tmdb && !row.tmdb_id) || (ids.tvdb && t.kind === 'show' && !row.tvdb_id) || (t.poster && !row.poster_url) || (t.overview && !row.overview)) {
      const imdb = ids.imdb && !get('SELECT 1 FROM titles WHERE imdb_id = ?', ids.imdb) ? ids.imdb : null;
      run('UPDATE titles SET imdb_id = coalesce(imdb_id, ?), tmdb_id = coalesce(tmdb_id, ?), tvdb_id = coalesce(tvdb_id, ?), poster_url = coalesce(poster_url, ?), overview = coalesce(overview, ?) WHERE id = ?',
        imdb, ids.tmdb ?? null, t.kind === 'show' ? ids.tvdb ?? null : null, t.poster ?? null, t.overview ?? null, row.id);
      return get<Title>('SELECT * FROM titles WHERE id = ?', row.id);
    }
    return row;
  }
  if (how === 'none') return undefined;
  const r = run('INSERT INTO titles (kind, type, imdb_id, tmdb_id, tvdb_id, title, norm, year, runtime, poster_url, overview) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    t.kind, t.kind === 'movie' ? 'movie' : 'tvSeries', ids.imdb ?? null, ids.tmdb ?? null, t.kind === 'show' ? ids.tvdb ?? null : null,
    t.title!, norm(t.title!), t.year ?? null, t.runtime ?? null, t.poster ?? null, t.overview ?? null);
  return get<Title>('SELECT * FROM titles WHERE id = ?', r.lastInsertRowid);
}

export function ensureEpisode(titleId: number, season: number, number: number): number {
  const e = get<{ id: number }>('SELECT id FROM episodes WHERE title_id = ? AND season = ? AND number = ?', titleId, season, number);
  return e?.id ?? Number(run('INSERT INTO episodes (title_id, season, number) VALUES (?, ?, ?)', titleId, season, number).lastInsertRowid);
}

/** SQL condition: the title is referenced by user data and must be kept. */
export const TRACKED = `(EXISTS (SELECT 1 FROM plays x WHERE x.title_id = t.id) OR EXISTS (SELECT 1 FROM user_titles x WHERE x.title_id = t.id)
  OR EXISTS (SELECT 1 FROM list_items x WHERE x.title_id = t.id) OR EXISTS (SELECT 1 FROM arr_library x WHERE x.title_id = t.id) OR EXISTS (SELECT 1 FROM arr_pushes x WHERE x.title_id = t.id)
  OR EXISTS (SELECT 1 FROM removed_plays x WHERE x.title_id = t.id) OR EXISTS (SELECT 1 FROM import_changes x WHERE x.title_id = t.id))`;

/** Moves everything that points at `from` onto `to`, then deletes `from`. */
export function mergeTitle(d: Db, from: number, to: number) {
  d.transaction(() => {
    for (const e of d.prepare('SELECT * FROM episodes WHERE title_id = ?').all(from) as { id: number; season: number; number: number }[]) {
      const hit = d.prepare('SELECT id FROM episodes WHERE title_id = ? AND season = ? AND number = ?').get(to, e.season, e.number) as { id: number } | undefined;
      if (hit) {
        d.prepare('UPDATE plays SET episode_id = ? WHERE episode_id = ?').run(hit.id, e.id);
        d.prepare('DELETE FROM episodes WHERE id = ?').run(e.id);
      } else d.prepare('UPDATE episodes SET title_id = ? WHERE id = ?').run(to, e.id);
    }
    for (const t of ['plays', 'removed_plays', 'import_changes']) d.prepare(`UPDATE ${t} SET title_id = ? WHERE title_id = ?`).run(to, from);
    d.prepare(`INSERT INTO user_titles SELECT user_id, ?, watchlisted_at, followed_at, dropped_at, rating, rated_at FROM user_titles WHERE title_id = ?
      ON CONFLICT DO UPDATE SET watchlisted_at = coalesce(watchlisted_at, excluded.watchlisted_at), followed_at = coalesce(followed_at, excluded.followed_at),
      dropped_at = coalesce(dropped_at, excluded.dropped_at), rating = coalesce(rating, excluded.rating), rated_at = coalesce(rated_at, excluded.rated_at)`).run(to, from);
    d.prepare('DELETE FROM user_titles WHERE title_id = ?').run(from);
    for (const t of ['list_items', 'arr_library', 'arr_pushes', 'plex_library']) {
      d.prepare(`UPDATE OR IGNORE ${t} SET title_id = ? WHERE title_id = ?`).run(to, from);
      d.prepare(`DELETE FROM ${t} WHERE title_id = ?`).run(from);
    }
    d.prepare('UPDATE titles SET poster_url = coalesce(poster_url, (SELECT poster_url FROM titles WHERE id = ?)), overview = coalesce(overview, (SELECT overview FROM titles WHERE id = ?)) WHERE id = ?').run(from, from, to);
    d.prepare('DELETE FROM titles WHERE id = ?').run(from);
  })();
}

/** Titles recorded from an import before the catalogue knew them are folded into their catalogue entry. */
export function mergeStubs(d: Db): number {
  const stubs = d.prepare('SELECT id, kind, tmdb_id, tvdb_id FROM titles WHERE imdb_id IS NULL AND (tmdb_id IS NOT NULL OR tvdb_id IS NOT NULL)').all() as Title[];
  let n = 0;
  for (const s of stubs) {
    const hit = ((s.tvdb_id && d.prepare('SELECT id FROM titles WHERE tvdb_id = ? AND kind = ? AND imdb_id IS NOT NULL ORDER BY votes DESC').get(s.tvdb_id, s.kind)) ||
      (s.tmdb_id && d.prepare('SELECT id FROM titles WHERE tmdb_id = ? AND kind = ? AND imdb_id IS NOT NULL ORDER BY votes DESC').get(s.tmdb_id, s.kind))) as { id: number } | undefined;
    if (hit) { mergeTitle(d, s.id, hit.id); n++; }
  }
  return n;
}

const split = (s: string) => s.split('|').filter(Boolean);
export const publicTitle = (t: Title) => ({
  id: t.id, kind: t.kind, type: t.type, title: t.title, originalTitle: t.original_title, year: t.year, endYear: t.end_year, runtime: t.runtime,
  genres: split(t.genres), languages: split(t.languages), countries: split(t.countries), rating: t.rating, votes: t.votes,
  trend: Math.round(t.trend), status: t.status, overview: t.overview, imdbId: t.imdb_id, tmdbId: t.tmdb_id, tvdbId: t.tvdb_id, metaSource: t.meta_source,
});

export function search(q: string, kind: Kind | undefined, limit: number): Title[] {
  const id = q.trim().match(/tt\d{5,}/)?.[0];
  if (id) return all<Title>('SELECT * FROM titles WHERE imdb_id = ?', id);
  const year = q.match(/\b(19|20)\d{2}\b(?=\D*$)/)?.[0];
  const terms = (q.normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 10);
  if (!terms.length) return [];
  const find = (words: string[], y?: string) => all<Title>(
    `SELECT t.* FROM titles_fts f JOIN titles t ON t.id = f.rowid WHERE titles_fts MATCH ? ${kind ? 'AND t.kind = ?' : ''} ${y ? 'AND t.year = ?' : ''}
     ORDER BY (t.norm = ? OR t.norm_original = ?) * 4 + ln(t.votes + 1) / 3 + ln(t.trend + 1) / 6 DESC LIMIT ?`,
    words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' '), ...(kind ? [kind] : []), ...(y ? [Number(y)] : []), norm(words.join('')), norm(words.join('')), limit);
  const rows = find(terms);
  if (year && terms.length > 1 && terms.at(-1) === year) {
    const dated = find(terms.slice(0, -1), year);
    return [...dated, ...rows.filter((r) => !dated.some((d) => d.id === r.id))].slice(0, limit);
  }
  return rows;
}

