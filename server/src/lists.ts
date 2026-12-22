import { parse as parseCsv } from 'csv-parse/sync';
import { z } from 'zod';
import { AppError, type User } from './auth.ts';
import { all, get, now, run, tx } from './db.ts';
import { TAG_TYPES, type TagType } from './facts.ts';
import { errText } from './log.ts';
import { fetchUserUrl } from './net.ts';
import { ensureStreaming, serviceName } from './streaming.ts';
import { resolveTitle, type Kind, type Title } from './titles.ts';

const words = z.array(z.string().regex(/^[\p{L}\p{N} _-]{1,40}$/u)).max(60).default([]);
const opt = (min: number, max: number) => z.number().min(min).max(max).nullish();
const ids = z.array(z.number().int().positive()).max(50).default([]);
export const SORTS = ['trend', 'weighted', 'votes', 'rating', 'year', 'title', 'runtime', 'random', 'streaming'] as const;

// ---- Advanced rules: a tree of conditions, where each group needs all or any of its parts ----
const NUMBERS = { year: 't.year', rating: 't.rating', votes: 't.votes', runtime: 't.runtime', myRating: 'x.rating', plays: 'count' } as const;
const TAGS = { genre: 't.genres', language: 't.languages', country: 't.countries', type: 't.type' } as const;
const FLAGS = ['watched', 'watchlist', 'dropped', 'library', 'ended'] as const;
const n = z.number().min(0).max(1e9);
/** TMDB's number and the name to show. Networks have negative numbers. */
const Tag = z.object({ id: z.number().int(), name: z.string().trim().min(1).max(100) });
const Tagged = Tag.extend({ type: z.enum(TAG_TYPES) });
type Tag = z.infer<typeof Tag>;
const Condition = z.discriminatedUnion('field', [
  z.object({ field: z.enum(Object.keys(NUMBERS) as (keyof typeof NUMBERS)[]), op: z.enum(['gte', 'lte', 'eq']), value: n }),
  z.object({ field: z.enum(Object.keys(TAGS) as (keyof typeof TAGS)[]), op: z.enum(['any', 'all', 'none']), value: words.unwrap().min(1, 'Choose at least one value') }),
  z.object({ field: z.enum(TAG_TYPES), op: z.enum(['any', 'all', 'none']), value: z.array(Tag).min(1, 'Choose at least one value').max(50) }),
  z.object({ field: z.literal('title'), op: z.enum(['has', 'not']), value: z.string().trim().min(1, 'Enter some text').max(100) }),
  z.object({ field: z.enum(FLAGS), op: z.literal('is'), value: z.boolean() }),
  z.object({ field: z.literal('lastWatched'), op: z.enum(['within', 'before']), value: z.number().int().min(1).max(36500) }),
  z.object({ field: z.literal('list'), op: z.enum(['in', 'not']), value: z.array(z.number().int().positive()).min(1, 'Choose at least one list').max(50) }),
]);
export type Condition = z.infer<typeof Condition>;
export interface Group { match: 'all' | 'any'; rules: (Condition | Group)[] }
const Group: z.ZodType<Group, Group> = z.object({ match: z.enum(['all', 'any']), get rules() { return z.array(z.union([Group, Condition])).max(50); } });
const isGroup = (x: Condition | Group): x is Group => 'rules' in x;
const size = (g: Group, depth = 1): number => (depth > 5 ? Infinity : g.rules.reduce((sum, x) => sum + (isGroup(x) ? size(x, depth + 1) : 1), 0));

export const Rules = z.object({
  kind: z.enum(['movie', 'show']),
  types: words, genresAny: words, genresAll: words, genresNone: words, languages: words, languagesNone: words, countries: words, countriesNone: words,
  yearMin: opt(1870, 2100), yearMax: opt(1870, 2100), lastYears: opt(0, 150), ratingMin: opt(0, 10), ratingMax: opt(0, 10),
  votesMin: opt(0, 1e8), votesMax: opt(0, 1e8), runtimeMin: opt(0, 2000), runtimeMax: opt(0, 2000),
  ended: z.boolean().nullish(), titleHas: z.string().max(100).nullish(), titleNot: z.string().max(100).nullish(),
  fromLists: ids, inLists: ids, notInLists: ids,
  services: z.array(z.number().int().positive()).max(12).default([]), serviceCountry: z.string().regex(/^([A-Z]{2})?$/).default(''),
  tags: z.array(Tagged).max(100).default([]), tagsNone: z.array(Tagged).max(100).default([]),
  certs: z.array(z.string().regex(/^[^|]{1,12}$/)).max(30).default([]), certCountry: z.string().regex(/^([A-Z]{2})?$/).default(''),
  hideWatched: z.boolean().default(false), hideDropped: z.boolean().default(false), hideInLibrary: z.boolean().default(false), hideWatchlisted: z.boolean().default(false),
  onlyWatchlisted: z.boolean().default(false), needsId: z.boolean().default(false),
  advanced: Group.refine((g) => size(g) <= 100, 'Use at most 100 conditions, in groups up to 5 deep').nullish(),
  sort: z.enum(SORTS).default('trend'), ascending: z.boolean().default(false), limit: z.number().int().min(1).max(5000).default(100),
});
export type Rules = z.infer<typeof Rules>;

export interface List {
  id: number; user_id: number; name: string; description: string; mode: 'smart' | 'static' | 'remote'; kind: Kind; rules: string | null; url: string | null;
  shared: number; feed_token: string; refreshed_at: string | null; error: string | null; created_at: string; updated_at: string;
}
const like = (s: string) => `%${s.trim().replace(/[\\%_]/g, '\\$&')}%`;

/** One rule: the words people read, and the SQL that decides it. `actual` is the column worth showing next to the result. */
interface Part { text: string; sql: string; params: unknown[]; actual?: string }
interface Branch { match: 'all' | 'any'; parts: (Part | Branch)[] }
const part = (text: string, sql: string, params: unknown[] = [], actual?: string): Part => ({ text, sql, params, actual });

const display = { language: new Intl.DisplayNames('en', { type: 'language' }), country: new Intl.DisplayNames('en', { type: 'region' }) };
const TYPE_NAMES: Record<string, string> = { movie: 'film', tvMovie: 'TV movie', video: 'straight to video', tvSpecial: 'special', short: 'short', tvShort: 'TV short', tvSeries: 'series', tvMiniSeries: 'mini-series' };
function named(field: string, v: string) {
  if (field === 'type') return TYPE_NAMES[v] ?? v;
  if (field !== 'language' && field !== 'country') return v;
  try { return display[field].of(v) ?? v; } catch { return v; }
}
const either = (xs: string[], word = 'or') => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${word} ${xs.at(-1)}`);
const marks = (xs: unknown[]) => xs.map(() => '?').join(',');

function tagPart(field: keyof typeof TAGS, op: 'any' | 'all' | 'none', values: string[]): Part {
  const col = TAGS[field], label = { genre: 'Genre', language: 'Language', country: 'Country', type: 'Format' }[field];
  const shown = values.map((v) => named(field, v));
  const text = op === 'none' ? `${label} is not ${either(shown)}` : `${label} is ${either(shown, op === 'all' ? 'and' : 'or')}`;
  if (field === 'type') return part(text, `${col} ${op === 'none' ? 'NOT ' : ''}IN (${marks(values)})`, values, col);
  const test = values.map(() => `instr(${col}, ?) ${op === 'none' ? '=' : '>'} 0`).join(op === 'any' ? ' OR ' : ' AND ');
  return part(text, `(${test})`, values.map((v) => `|${v}|`), col);
}
const TAG_NAMES: Record<TagType, string> = { keyword: 'Keyword', cast: 'Cast', director: 'Director or creator', studio: 'Studio or network', franchise: 'Franchise' };
function peoplePart(type: TagType, op: 'any' | 'all' | 'none', given: Tag[]): Part {
  const xs = [...new Map(given.map((x) => [x.id, x])).values()], label = TAG_NAMES[type];
  const text = `${label} ${op === 'none' ? 'does not include' : 'includes'} ${either(xs.map((x) => x.name), op === 'all' ? 'and' : 'or')}`;
  const within = `t.id ${op === 'none' ? 'NOT ' : ''}IN (SELECT title_id FROM title_tags WHERE type = '${type}' AND tag IN (${marks(xs)})${op === 'all' ? ` GROUP BY title_id HAVING count(*) = ${xs.length}` : ''})`;
  return part(text, within, xs.map((x) => x.id), `(SELECT group_concat(g.name, '|') FROM title_tags x JOIN tags g ON g.type = x.type AND g.id = x.tag WHERE x.title_id = t.id AND x.type = '${type}')`);
}
/** Ratings are kept as |US:PG-13|GB:12A|. The country is two letters, checked before it gets here. */
function certPart(country: string, certs: string[]): Part {
  const f = '(SELECT f.certs FROM title_facts f WHERE f.title_id = t.id)', from = `substr(${f}, instr(${f}, '|${country}:') + 4)`;
  return part(`Age rating in ${named('country', country)} is ${either(certs)}`, `t.id IN (SELECT f.title_id FROM title_facts f WHERE ${certs.map(() => 'instr(f.certs, ?) > 0').join(' OR ')})`,
    certs.map((c) => `|${country}:${c}|`), `(CASE WHEN instr(${f}, '|${country}:') > 0 THEN substr(${from}, 1, instr(${from}, '|') - 1) END)`);
}
const titlePart = (has: boolean, v: string) => has
  ? part(`Title contains \u201c${v.trim()}\u201d`, "(t.title LIKE ? ESCAPE '\\' OR t.original_title LIKE ? ESCAPE '\\')", [like(v), like(v)])
  : part(`Title does not contain \u201c${v.trim()}\u201d`, "t.title NOT LIKE ? ESCAPE '\\'", [like(v)]);
function listPart(xs: number[], inside: boolean): Part {
  const names = xs.map((id) => get<{ name: string }>('SELECT name FROM lists WHERE id = ?', id)?.name ?? 'a deleted list');
  return part(`${inside ? 'In' : 'Not in'} ${either(names)}`, `t.id ${inside ? '' : 'NOT '}IN (SELECT title_id FROM list_items WHERE list_id IN (${marks(xs)}))`, xs);
}
/** The titles on the chosen services. Used both to filter and to order. */
const ON_SERVICES = (xs: number[]) => `kind = ? AND country = ? AND service IN (${marks(xs)})`;
function servicePart(r: Rules): Part {
  const names = r.services.map((s) => serviceName(r.kind, r.serviceCountry, s));
  return part(`Popular on ${either(names)} in ${named('country', r.serviceCountry)}`, `t.id IN (SELECT title_id FROM streaming_titles WHERE ${ON_SERVICES(r.services)})`, [r.kind, r.serviceCountry, ...r.services]);
}
function flagPart(field: (typeof FLAGS)[number], yes: boolean, userId: number): Part {
  const not = yes ? '' : 'NOT ';
  const mark = (col: string) => `${not}EXISTS (SELECT 1 FROM user_titles x WHERE x.user_id = ? AND x.title_id = t.id AND x.${col} IS NOT NULL)`;
  switch (field) {
    case 'watched': return part(yes ? 'You have watched it' : 'You have not watched it', `${not}EXISTS (SELECT 1 FROM plays x WHERE x.user_id = ? AND x.title_id = t.id)`, [userId]);
    case 'watchlist': return part(yes ? 'On your watchlist' : 'Not on your watchlist', mark('watchlisted_at'), [userId]);
    case 'dropped': return part(yes ? 'You dropped it' : 'You have not dropped it', mark('dropped_at'), [userId]);
    case 'library': return part(yes ? 'In Sonarr or Radarr' : 'Not in Sonarr or Radarr', `${not}EXISTS (SELECT 1 FROM arr_library x WHERE x.title_id = t.id)`);
    case 'ended': return part(yes ? 'The show has ended' : 'The show is still running', yes ? "(t.end_year IS NOT NULL OR t.status = 'ended')" : "(t.end_year IS NULL AND t.status IS NOT 'ended')");
  }
}
const NUMBER_NAMES = { year: 'Year', rating: 'IMDb rating', votes: 'IMDb votes', runtime: 'Runtime in minutes', myRating: 'Your rating', plays: 'Times watched' };
const show = (field: string, v: number) => (field === 'year' ? String(v) : v.toLocaleString('en'));
function numberPart(field: keyof typeof NUMBERS, op: 'gte' | 'lte' | 'eq', v: number, userId: number): Part {
  const sign = { gte: '>=', lte: '<=', eq: '=' }[op], text = `${NUMBER_NAMES[field]} is ${{ gte: 'at least ', lte: 'at most ', eq: '' }[op]}${show(field, v)}`;
  // Text in the query is never user input: the user's ID is an integer from the database.
  const col = field === 'myRating' ? `(SELECT x.rating FROM user_titles x WHERE x.user_id = ${Number(userId)} AND x.title_id = t.id)`
    : field === 'plays' ? `(SELECT count(*) FROM plays x WHERE x.user_id = ${Number(userId)} AND x.title_id = t.id)` : NUMBERS[field];
  return part(text, `${col} ${sign} ?`, [v], col);
}
function conditionPart(c: Condition, userId: number): Part {
  switch (c.field) {
    case 'genre': case 'language': case 'country': case 'type': return tagPart(c.field, c.op, c.value);
    case 'keyword': case 'cast': case 'director': case 'studio': case 'franchise': return peoplePart(c.field, c.op, c.value);
    case 'title': return titlePart(c.op === 'has', c.value);
    case 'list': return listPart(c.value, c.op === 'in');
    case 'lastWatched': {
      const since = new Date(Date.now() - c.value * 86400_000).toISOString();
      const last = `(SELECT max(x.watched_at) FROM plays x WHERE x.user_id = ${Number(userId)} AND x.title_id = t.id)`;
      return part(`Last watched ${c.op === 'within' ? 'in the past' : 'more than'} ${c.value} days${c.op === 'within' ? '' : ' ago'}`, `${last} ${c.op === 'within' ? '>=' : '<'} ?`, [since], last);
    }
    case 'watched': case 'watchlist': case 'dropped': case 'library': case 'ended': return flagPart(c.field, c.value, userId);
    default: return numberPart(c.field, c.op, c.value, userId);
  }
}
/** Groups left empty while editing have no effect. */
function branch(g: Group, userId: number): Branch {
  return { match: g.match, parts: g.rules.map((x) => (isGroup(x) ? branch(x, userId) : conditionPart(x, userId))).filter((x) => !('parts' in x) || x.parts.length) };
}

export function describe(r: Rules, userId: number): (Part | Branch)[] {
  const out: (Part | Branch)[] = [part(r.kind === 'movie' ? 'It is a movie' : 'It is a show', 't.kind = ?', [r.kind])];
  const num = (field: keyof typeof NUMBERS, min?: number | null, max?: number | null) => { if (min != null) out.push(numberPart(field, 'gte', min, userId)); if (max != null) out.push(numberPart(field, 'lte', max, userId)); };
  if (r.types.length) out.push(tagPart('type', 'any', r.types));
  else if (r.kind === 'movie') out.push(tagPart('type', 'any', ['movie', 'tvMovie', 'video']));
  for (const [field, any, none] of [['genre', r.genresAny, r.genresNone], ['language', r.languages, r.languagesNone], ['country', r.countries, r.countriesNone]] as const) {
    if (any.length) out.push(tagPart(field, 'any', any));
    if (none.length) out.push(tagPart(field, 'none', none));
  }
  if (r.genresAll.length) out.push(tagPart('genre', 'all', r.genresAll));
  num('year', r.yearMin, r.yearMax);
  if (r.lastYears != null) num('year', new Date().getUTCFullYear() - r.lastYears);
  num('rating', r.ratingMin || null, r.ratingMax);
  num('votes', r.votesMin, r.votesMax);
  num('runtime', r.runtimeMin, r.runtimeMax);
  if (r.ended != null) out.push(flagPart('ended', r.ended, userId));
  if (r.services.length) out.push(servicePart(r));
  // Two actors mean either of them. An actor and a keyword mean both.
  for (const type of TAG_TYPES) for (const [op, xs] of [['any', r.tags], ['none', r.tagsNone]] as const) {
    const these = xs.filter((x) => x.type === type);
    if (these.length) out.push(peoplePart(type, op, these));
  }
  if (r.certs.length && r.certCountry) out.push(certPart(r.certCountry, r.certs));
  if (r.titleHas?.trim()) out.push(titlePart(true, r.titleHas));
  if (r.titleNot?.trim()) out.push(titlePart(false, r.titleNot));
  if (r.fromLists.length) out.push(listPart(r.fromLists, true));
  for (const l of r.inLists) out.push(listPart([l], true));
  if (r.notInLists.length) out.push(listPart(r.notInLists, false));
  if (r.hideWatched) out.push(flagPart('watched', false, userId));
  if (r.hideDropped) out.push(flagPart('dropped', false, userId));
  if (r.hideWatchlisted) out.push(flagPart('watchlist', false, userId));
  if (r.onlyWatchlisted) out.push(flagPart('watchlist', true, userId));
  if (r.hideInLibrary) out.push(flagPart('library', false, userId));
  if (r.needsId) out.push(part(`Has a ${r.kind === 'movie' ? 'TMDB' : 'TVDB'} ID`, r.kind === 'movie' ? 't.tmdb_id IS NOT NULL' : 't.tvdb_id IS NOT NULL'));
  if (r.advanced) { const b = branch(r.advanced, userId); if (b.parts.length) out.push(b); }
  return out;
}
function join(x: Part | Branch, params: unknown[]): string {
  if (!('parts' in x)) { params.push(...x.params); return x.sql; }
  return `(${x.parts.map((y) => join(y, params)).join(x.match === 'all' ? ' AND ' : ' OR ')})`;
}
/** Builds the query for a rule set. Every value is bound, never interpolated. */
function compile(r: Rules, userId: number): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  return { where: describe(r, userId).map((x) => join(x, params)).join(' AND '), params };
}

export type Reason = { text: string; ok: boolean; actual: string | null } | { match: 'all' | 'any'; ok: boolean; parts: Reason[] };
/** Checks one title against every rule separately, using the same SQL that builds the list. */
export function explain(r: Rules, userId: number, titleId: number): Reason[] {
  const one = (x: Part | Branch): Reason => {
    if ('parts' in x) { const parts = x.parts.map(one); return { match: x.match, parts, ok: x.match === 'all' ? parts.every((p) => p.ok) : parts.some((p) => p.ok) }; }
    const row = get<{ ok: number | null; actual: string | number | null }>(`SELECT (${x.sql}) ok, ${x.actual ?? 'NULL'} actual FROM titles t WHERE t.id = ?`, ...x.params, titleId)!;
    const field = (Object.entries(TAGS).find(([, c]) => c === x.actual)?.[0]) ?? '';
    const shown = !x.actual ? null : row.actual === null || row.actual === '' ? 'unknown'
      : typeof row.actual === 'number' ? show(x.actual === 't.year' ? 'year' : '', row.actual)
      : /^\d{4}-\d\d-\d\dT/.test(row.actual) ? row.actual.slice(0, 10) : row.actual.split('|').filter(Boolean).map((v) => named(field, v)).join(', ');
    return { text: x.text, ok: !!row.ok, actual: shown };
  };
  return describe(r, userId).map(one);
}

function order(r: Rules): { by: string; params: unknown[] } {
  if (r.sort === 'random') return { by: 'random()', params: [] };
  const dir = r.ascending ? 'ASC' : 'DESC';
  if (r.sort === 'streaming' && r.services.length) {
    return { by: `(SELECT min(rank) FROM streaming_titles x WHERE x.title_id = t.id AND ${ON_SERVICES(r.services)}) ${r.ascending ? 'DESC' : 'ASC'} NULLS LAST, t.votes DESC, t.id`, params: [r.kind, r.serviceCountry, ...r.services] };
  }
  const col = { streaming: 't.trend', trend: 't.trend', weighted: 't.weighted', votes: 't.votes', rating: 't.rating', year: 't.year', title: 't.title COLLATE NOCASE', runtime: 't.runtime' }[r.sort];
  return { by: `${col} ${dir} NULLS LAST, t.votes DESC, t.id`, params: [] };
}

export function evaluate(r: Rules, userId: number, limit = r.limit, offset = 0): Title[] {
  const { where, params } = compile(r, userId), o = order(r);
  // Only the numbers first: that much the indexes can answer without reading a single whole row.
  const ids = all<{ id: number }>(`SELECT t.id FROM titles t WHERE ${where} ORDER BY ${o.by} LIMIT ? OFFSET ?`, ...params, ...o.params, limit, offset);
  return ids.map((x) => get<Title>('SELECT * FROM titles WHERE id = ?', x.id)!);
}
export function countMatches(r: Rules, userId: number): number {
  const { where, params } = compile(r, userId);
  return get<{ n: number }>(`SELECT count(*) n FROM titles t WHERE ${where}`, ...params)!.n;
}

const listsIn = (g: Group | null | undefined): number[] => (g?.rules ?? []).flatMap((x) => (isGroup(x) ? listsIn(x) : x.field === 'list' ? x.value : []));
export const sources = (r: Pick<Rules, 'fromLists' | 'inLists' | 'notInLists' | 'advanced'>) => [...new Set([...(r.fromLists ?? []), ...(r.inLists ?? []), ...(r.notInLists ?? []), ...listsIn(r.advanced)])];
const sourcesOf = (l: Pick<List, 'mode' | 'rules'>) => (l.mode === 'smart' && l.rules ? sources(JSON.parse(l.rules)) : []);
/** For rules from another server, where list IDs mean nothing. */
export function withoutLists(g: Group): Group {
  return { match: g.match, rules: g.rules.flatMap((x): (Condition | Group)[] => (isGroup(x) ? [withoutLists(x)] : x.field === 'list' ? [] : [x])) };
}

/**
 * A rule set may only read lists its owner can see. Otherwise list IDs could be used to read private lists.
 * It also may not lead back to itself through other lists, as its contents would then depend on the order of refreshes.
 */
export function checkReferences(r: Rules, user: { id: number }, self?: number) {
  for (const id of sources(r)) {
    const l = get<List>('SELECT * FROM lists WHERE id = ? AND (user_id = ? OR shared = 1)', id, user.id);
    if (!l) throw new AppError(400, 'One of the source lists no longer exists, or is not shared with you');
    if (id === self) throw new AppError(400, 'A list cannot use itself as a source');
    if (self === undefined) continue;
    const seen = new Set<number>(), open = [l];
    for (let x = open.pop(); x; x = open.pop()) {
      for (const next of sourcesOf(x)) {
        if (next === self) throw new AppError(400, `This would make a loop: \u201c${l.name}\u201d already uses this list${x.id === l.id ? '' : ', through other lists'}`);
        if (seen.has(next)) continue;
        seen.add(next);
        const row = get<List>('SELECT * FROM lists WHERE id = ?', next);
        if (row) open.push(row);
      }
    }
  }
}

export function replaceItems(listId: number, titleIds: number[]) {
  tx(() => {
    const had = new Map(all<{ title_id: number; added_at: string }>('SELECT title_id, added_at FROM list_items WHERE list_id = ?', listId).map((r) => [r.title_id, r.added_at]));
    run('DELETE FROM list_items WHERE list_id = ?', listId);
    const at = now();
    [...new Set(titleIds)].forEach((id, i) => run('INSERT INTO list_items VALUES (?, ?, ?, ?)', listId, id, i, had.get(id) ?? at));
    run('UPDATE lists SET refreshed_at = ?, error = NULL WHERE id = ?', at, listId);
  });
}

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

/** What a smart or linked list should hold now. Saves nothing about the list. */
export async function contentsOf(l: List): Promise<number[]> {
  if (l.mode === 'smart') {
    const r = Rules.parse(JSON.parse(l.rules!));
    checkReferences(r, { id: l.user_id }, l.id);
    await ensureStreaming(r);
    return evaluate(r, l.user_id).map((t) => t.id);
  }
  const text = await fetchUserUrl(l.url!), rows = parseRemote(text, l.kind).slice(0, 10_000);
  if (!rows.length && parseRemote(text, l.kind === 'movie' ? 'show' : 'movie').length) {
    throw new Error(l.kind === 'movie' ? 'This address holds shows, not movies. Edit the list and choose Shows.' : 'This address holds movies, not shows. Edit the list and choose Movies.');
  }
  return tx(() => rows.map((r) => resolveTitle({ kind: l.kind, ids: r.ids, title: r.title, year: r.year })?.id).filter((x): x is number => !!x));
}

export async function refreshList(l: List): Promise<number> {
  try {
    if (l.mode !== 'static') {
      const found = await contentsOf(l);
      // An empty answer from a list that had items is far more often an outage than an intended change.
      if (l.mode === 'remote' && !found.length && get('SELECT 1 FROM list_items WHERE list_id = ?', l.id)) throw new Error('The source returned no usable items, so the previous contents were kept');
      replaceItems(l.id, found);
    }
  } catch (e) {
    run('UPDATE lists SET error = ? WHERE id = ?', errText(e), l.id);
    throw e;
  }
  return get<{ n: number }>('SELECT count(*) n FROM list_items WHERE list_id = ?', l.id)!.n;
}

/** Remote lists first, then smart lists with sources after the lists they read. */
export async function refreshAll(progress: (m: string, f?: number) => void) {
  const lists = all<List>("SELECT * FROM lists WHERE mode <> 'static' ORDER BY mode = 'smart', id");
  const done = new Set<number>(), visiting = new Set<number>();
  const failed: string[] = [];
  const visit = async (l: List): Promise<void> => {
    if (done.has(l.id) || visiting.has(l.id)) return;
    visiting.add(l.id);
    for (const d of sourcesOf(l)) { const dep = lists.find((x) => x.id === d); if (dep) await visit(dep); }
    progress(l.name, done.size / lists.length);
    try { await refreshList(l); } catch (e) { failed.push(`${l.name}: ${errText(e)}`); }
    done.add(l.id);
    await new Promise((r) => setImmediate(r));
  };
  for (const l of lists) await visit(l);
  return { refreshed: lists.length - failed.length, failed };
}

export const itemsOf = (listId: number, limit = 10_000, offset = 0) =>
  all<Title>('SELECT t.* FROM list_items li JOIN titles t ON t.id = li.title_id WHERE li.list_id = ? ORDER BY li.position LIMIT ? OFFSET ?', listId, limit, offset);

export function getList(id: number, user: User, write = false): List {
  const l = get<List>('SELECT * FROM lists WHERE id = ?', id);
  if (!l || (l.user_id !== user.id && (write || !l.shared))) throw new AppError(404, 'That list does not exist');
  return l;
}
/** Radarr reads `id` (TMDB) in its "Custom Lists" type and `imdb_id` in "StevenLu Custom", so one document serves both. */
export const radarrFeed = (listId: number) => itemsOf(listId).filter((t) => t.tmdb_id || t.imdb_id).map((t) => ({ id: t.tmdb_id ?? 0, title: t.title, imdb_id: t.imdb_id ?? '', release_year: t.year }));
export const sonarrFeed = (listId: number) => itemsOf(listId).filter((t) => t.tvdb_id || t.tmdb_id || t.imdb_id).map((t) => ({ title: t.title, tvdbId: t.tvdb_id ?? 0, tmdbId: t.tmdb_id ?? 0, imdbId: t.imdb_id ?? '' }));
