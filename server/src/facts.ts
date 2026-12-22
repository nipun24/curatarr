import { all, get, now, run } from './db.ts';
import { norm, TRACKED, type Kind, type Title } from './titles.ts';

/** What TMDB knows about a title beyond its basics, kept so that lists can filter on it. */
export const TAG_TYPES = ['keyword', 'cast', 'director', 'studio', 'franchise'] as const;
export type TagType = (typeof TAG_TYPES)[number];
export interface Facts { tags: { type: TagType; id: number; name: string }[]; certs: string }

/** Titles nobody votes on would double the size of the database for filters that hardly ever show them. */
const MIN_VOTES = 500;
export const wantsFacts = (t: Title) => t.votes >= MIN_VOTES || !!get(`SELECT 1 FROM titles t WHERE t.id = ? AND ${TRACKED}`, t.id);
/** Titles matched before these filters existed, or that became popular since. The ones somebody uses come first. */
const MISSING = 't.tmdb_id IS NOT NULL AND t.tmdb_synced_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM title_facts f WHERE f.title_id = t.id)';
/** Reads the short lists of what somebody uses, rather than asking about every title in the catalogue. */
const USED = 't.id IN (SELECT title_id FROM user_titles UNION SELECT title_id FROM plays UNION SELECT title_id FROM list_items UNION SELECT title_id FROM arr_library)';
export const missingFacts = (limit: number) => {
  const mine = all<Title>(`SELECT t.* FROM titles t WHERE ${MISSING} AND ${USED} LIMIT ?`, limit);
  return mine.length ? mine : all<Title>(`SELECT t.* FROM titles t WHERE ${MISSING} AND t.votes >= ${MIN_VOTES} ORDER BY t.votes DESC LIMIT ?`, limit);
};
export const countMissing = () => get<{ n: number }>(`SELECT count(*) n FROM titles t WHERE ${MISSING} AND (t.votes >= ${MIN_VOTES} OR ${USED})`)!.n;

/** The first age rating of each country. */
export function certificates(r: any, movie: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const x of (movie ? r.release_dates : r.content_ratings)?.results ?? []) {
    const c = movie ? x.release_dates?.find((d: any) => d.certification)?.certification : x.rating;
    if (c) out[x.iso_3166_1] = c;
  }
  return out;
}

export const FACT_PARTS = { movie: 'keywords,credits,release_dates', show: 'external_ids,keywords,aggregate_credits,content_ratings' };
export function readFacts(r: any, kind: Kind): Facts {
  const movie = kind === 'movie', seen = new Set<string>(), tags: Facts['tags'] = [];
  const add = (type: TagType, xs: any[] | undefined, id = (x: any) => x.id) => {
    for (const x of xs ?? []) if (x?.id && x.name && !seen.has(`${type}${id(x)}`)) { seen.add(`${type}${id(x)}`); tags.push({ type, id: id(x), name: String(x.name).slice(0, 100) }); }
  };
  const credits = (movie ? r.credits : r.aggregate_credits) ?? {};
  add('keyword', movie ? r.keywords?.keywords : r.keywords?.results);
  add('cast', credits.cast?.slice(0, 10));
  add('director', movie ? credits.crew?.filter((c: any) => c.job === 'Director') : r.created_by);
  add('studio', r.production_companies);
  add('studio', r.networks, (x) => -x.id); // networks are numbered apart from companies
  if (movie) add('franchise', [r.belongs_to_collection]);
  const certs = Object.entries(certificates(r, movie)).filter(([c, v]) => /^[A-Z]{2}$/.test(c) && /^[^|]{1,12}$/.test(v)).map(([c, v]) => `${c}:${v}`);
  return { tags, certs: certs.length ? `|${certs.join('|')}|` : '' };
}

/** Replaces what is known about a title. `uses` counts titles, so that searches can put the common names first. */
export function storeFacts(titleId: number, facts: Facts = { tags: [], certs: '' }) {
  run('UPDATE tags SET uses = uses - 1 WHERE (type, id) IN (SELECT type, tag FROM title_tags WHERE title_id = ?)', titleId);
  run('DELETE FROM title_tags WHERE title_id = ?', titleId);
  for (const x of facts.tags) {
    run('INSERT INTO tags (type, id, name, norm, uses) VALUES (?, ?, ?, ?, 1) ON CONFLICT DO UPDATE SET name = excluded.name, norm = excluded.norm, uses = uses + 1', x.type, x.id, x.name, norm(x.name));
    run('INSERT INTO title_tags (type, tag, title_id) VALUES (?, ?, ?)', x.type, x.id, titleId);
  }
  run('INSERT INTO title_facts (title_id, certs, fetched_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET certs = excluded.certs, fetched_at = excluded.fetched_at', titleId, facts.certs, now());
}
/** A title that could not be read is skipped until its next check. */
export const skipFacts = (titleId: number) => run("INSERT INTO title_facts (title_id, certs, fetched_at) VALUES (?, '', ?) ON CONFLICT DO NOTHING", titleId, now());

/** Names that start with the text come first, then names with a word that does, by how many titles have them. */
export function searchTags(type: TagType, q: string) {
  const text = norm(q);
  const rows = text
    ? all("SELECT id, name, uses FROM tags WHERE type = ? AND uses > 0 AND instr(norm, ?) > 0 ORDER BY norm = ? DESC, substr(norm, 1, ?) = ? DESC, uses DESC, name LIMIT 12", type, text, text, text.length, text)
    : all('SELECT id, name, uses FROM tags WHERE type = ? AND uses > 0 ORDER BY uses DESC LIMIT 12', type);
  return { items: rows, collecting: !!get("SELECT 1 FROM jobs WHERE type = 'titles.match' AND status IN ('queued', 'running')") };
}

let rated: Map<string, Map<string, number>> | undefined;
/** The age ratings used in a country, and the countries that have any. */
export function ageRatings(kind: Kind, country: string, again = false) {
  if (!rated || again) {
    const by = new Map<string, Map<string, number>>();
    for (const r of all<{ kind: Kind; certs: string }>("SELECT t.kind, f.certs FROM title_facts f JOIN titles t ON t.id = f.title_id WHERE f.certs <> ''")) {
      for (const x of r.certs.split('|')) if (x) {
        const key = `${r.kind}${x.slice(0, 2)}`, m = by.get(key) ?? by.set(key, new Map()).get(key)!;
        m.set(x.slice(3), (m.get(x.slice(3)) ?? 0) + 1);
      }
    }
    if (!by.size) return { countries: [], ratings: [] };
    rated = by;
  }
  const by = rated, found = [...(by.get(kind + country) ?? [])], most = Math.max(0, ...found.map(([, n]) => n));
  const ORDER = ['G', 'TV-Y', 'TV-Y7', 'TV-G', 'PG', 'TV-PG', 'PG-13', 'TV-14', 'R', 'TV-MA', 'NC-17', 'NR'];
  const at = (x: string) => { const i = ORDER.indexOf(x); return i < 0 ? 99 : i; };
  return {
    countries: [...by].filter(([k, m]) => k.startsWith(kind) && [...m.values()].reduce((a, b) => a + b, 0) >= 20).map(([k]) => k.slice(kind.length)).sort(),
    ratings: found.filter(([, n]) => n >= most / 500).map(([x]) => x).sort((a, b) => at(a) - at(b) || a.localeCompare(b, 'en', { numeric: true })),
  };
}

let counted: { genres: string[]; languages: string[]; countries: string[] } | undefined;
/** The genres, languages and countries to choose from. A background job counts them again, so nobody waits for that. */
export function facets(again = false) {
  if (counted && !again) return counted;
  const tally = (col: string) => {
    const n = new Map<string, number>();
    for (const r of all<{ v: string; c: number }>(`SELECT ${col} v, count(*) c FROM titles WHERE votes >= 500 AND ${col} <> '' GROUP BY ${col}`)) for (const x of r.v.split('|')) if (x) n.set(x, (n.get(x) ?? 0) + r.c);
    return [...n].sort((a, b) => b[1] - a[1]).map(([x]) => x);
  };
  const value = { genres: tally('genres').sort(), languages: tally('languages'), countries: tally('countries') };
  if (value.genres.length) counted = value;
  return value;
}
