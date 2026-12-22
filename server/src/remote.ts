import { parse as parseCsv } from 'csv-parse/sync';
import { tx } from './db.ts';
import { fetchUserUrl } from './net.ts';
import { resolveTitle, type Kind } from './titles.ts';

/** Reads the common list formats: MDBList, Radarr and Sonarr JSON, Trakt-style items, IMDb CSV, or plain IMDb IDs. */
function parseRemote(text: string, kind: Kind): { ids: { imdb?: string; tmdb?: number; tvdb?: number }; title?: string; year?: number }[] {
  const trimmed = text.trim().replace(/^\uFEFF/, '');
  if (/^[[{]/.test(trimmed)) {
    let d: any;
    try { d = JSON.parse(trimmed); } catch { throw new Error('The address returned broken JSON'); }
    const rows: any[] = Array.isArray(d) ? d : [...(kind === 'movie' ? d.movies ?? [] : d.shows ?? d.series ?? []), ...(d.items ?? d.results ?? [])];
    return rows.flatMap((raw) => {
      if (typeof raw === 'string') return [{ ids: { imdb: raw } }];
      if (!raw || typeof raw !== 'object') return [];
      const type = String(raw.mediatype ?? raw.media_type ?? raw.type ?? '').toLowerCase();
      if ((kind === 'movie' && (/show|series|tv$/.test(type) || raw.show)) || (kind === 'show' && (type === 'movie' || raw.movie))) return [];
      const x = raw.movie ?? raw.show ?? raw;
      const i = x.ids ?? {};
      const bare = typeof x.id === 'number' ? x.id : undefined; // MDBList and Radarr both use "id" for TMDB
      return [{
        ids: { imdb: x.imdb_id ?? x.imdbId ?? i.imdb, tmdb: x.tmdb_id ?? x.tmdbId ?? i.tmdb ?? bare, tvdb: x.tvdb_id ?? x.tvdbId ?? x.tvdbid ?? i.tvdb },
        title: x.title ?? x.name, year: Number(x.release_year ?? x.year) || undefined,
      }];
    });
  }
  if (/^[^\n]*\b(Const|imdb_id|imdbId)\b/.test(trimmed)) {
    const rows = parseCsv(trimmed, { columns: true, skip_empty_lines: true, relax_column_count: true, relax_quotes: true }) as Record<string, string>[];
    return rows.map((r) => ({ ids: { imdb: r.Const ?? r.imdb_id ?? r.imdbId }, title: r.Title ?? r.title, year: Number(r.Year ?? r.year) || undefined }));
  }
  const found = trimmed.startsWith('<') ? [] : trimmed.match(/\btt\d{6,}\b/g) ?? [];
  if (!found.length) throw new Error('The address did not return a list in a known format');
  return [...new Set(found)].map((imdb) => ({ ids: { imdb } }));
}

/** The titles of a list somewhere else, in its order. */
export async function readAddress(url: string, kind: Kind): Promise<number[]> {
  const text = await fetchUserUrl(url), rows = parseRemote(text, kind).slice(0, 10_000);
  if (!rows.length && parseRemote(text, kind === 'movie' ? 'show' : 'movie').length) {
    throw new Error(kind === 'movie' ? 'This address holds shows, not movies. Edit the list and choose Shows.' : 'This address holds movies, not shows. Edit the list and choose Movies.');
  }
  return tx(() => rows.map((r) => resolveTitle({ kind, ids: r.ids, title: r.title, year: r.year })?.id).filter((x): x is number => !!x));
}
