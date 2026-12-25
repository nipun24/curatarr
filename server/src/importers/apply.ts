import { randomToken } from '../crypto.ts';
import { all, get, now, run, tx } from '../db.ts';
import { withCharts } from '../charts.ts';
import { Rules, withoutLists, type Group } from '../lists.ts';
import { errText, log } from '../log.ts';
import { identify } from '../sources.ts';
import { ensureEpisode, matchTitle, resolveTitle, type Ids, type Kind, type Title } from '../titles.ts';
import { addPlay, DUPLICATE_HOURS, setState } from '../tracking.ts';
import type { ImportItem, Parsed } from './parse.ts';

export interface ImportOptions { ratingsAsWatched: boolean }
interface ImportReport {
  source: string; read: number; plays: number; duplicates: number; ratings: number; watchlist: number; shows: number; listItems: number;
  skippedCount: number; skipped: { title: string; reason: string; count: number }[];
}
/** One title as the file names it, and what it was matched to. */
export interface TitleGroup { index: number; kind: Kind; title: string; year: number | null; entries: number; how: 'id' | 'name' | 'found' | 'guess' | 'new' | 'none'; titleId: number | null;
  /** IDs learned online, for a title the catalogue could not place by itself. */
  ids?: Ids; foundYear?: number }
/** The user's corrections, by group index: a title to use, or null to leave the entry out. */
export type Choices = Record<string, number | null>;
type Progress = (m: string, f?: number) => void;

const pause = () => new Promise((res) => setImmediate(res)); // lets web requests through
const named = (i: ImportItem) => i.title || (i.ids.tvdb ? `TVDB ${i.ids.tvdb}` : i.ids.imdb || undefined);
const input = (i: ImportItem) => ({ kind: i.kind, ids: i.ids, title: named(i), year: i.year, before: i.before, guess: true });
const keyOf = (i: ImportItem) => JSON.stringify([i.kind, i.ids, i.title, i.year]);
// IMDb has no viewing history, so a rating is its only sign that a film was seen. Other sources record viewings themselves.
const isPlay = (i: ImportItem, parsed: Parsed, o: ImportOptions) =>
  (i.kind === 'show' ? i.season !== undefined && i.episode !== undefined : !!i.watched || (!!i.rating && !!i.ratedAt && o.ratingsAsWatched && parsed.source === 'IMDb'));
const emptyReport = (p: Parsed): ImportReport => ({ source: p.source, read: p.items.length, plays: 0, duplicates: 0, ratings: 0, watchlist: 0, shows: 0, listItems: 0, skippedCount: 0, skipped: [] });

/** Numbers each distinct title in the order it first appears, so that preview and import agree on the numbering. */
function indexTitles() {
  const seen = new Map<string, number>();
  return { seen, of: (i: ImportItem) => { const k = keyOf(i); let n = seen.get(k); if (n === undefined) seen.set(k, (n = seen.size)); return n; } };
}

function skipper(r: ImportReport) {
  const skipped = new Map<string, { title: string; reason: string; count: number }>();
  return {
    add(i: ImportItem, reason: string) {
      r.skippedCount++;
      const title = `${named(i) ?? 'Untitled'}${i.year ? ` (${i.year})` : ''}`;
      const e = skipped.get(title + reason);
      if (e) e.count++; else skipped.set(title + reason, { title, reason, count: 1 });
    },
    finish() { r.skipped = [...skipped.values()].sort((a, b) => b.count - a.count).slice(0, 500); },
  };
}

/** Asks TMDB or TVDB about titles the catalogue could not place. Without a key, or when they are down, those simply stay unmatched. */
async function findOnline(lost: [TitleGroup, ImportItem][], progress: (done: number) => void) {
  const queue = [...lost];
  let done = 0, failures = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let x = queue.shift(); x && failures < 5; x = queue.shift()) {
      const [group, item] = x;
      try {
        const hit = await identify(input(item));
        if (hit) {
          const named = hit.dead ? matchTitle({ ...input(item), ids: {} }) : undefined;
          const m = named?.row ? named : matchTitle({ ...input(item), ids: { ...(hit.dead ? {} : item.ids), ...hit.ids }, year: item.year ?? hit.year });
          // A title only the search suggested is not added to the catalogue unless it is certain.
          if (m.row) Object.assign(group, { how: hit.sure ? 'found' : 'guess', titleId: m.row.id, ids: hit.ids, foundYear: hit.year });
          else if (hit.sure && m.how === 'new') Object.assign(group, { how: 'new', ids: hit.ids, foundYear: hit.year });
        }
        failures = 0;
      } catch (e) { failures++; log.warn('Could not look up a title', { title: group.title, error: errText(e) }); }
      progress(++done);
    }
  }));
}

/** Works out what an import would do. Only reads, so it can run while people use the app. */
export async function previewImport(userId: number, parsed: Parsed, o: ImportOptions, progress: Progress = () => {}): Promise<{ report: ImportReport; groups: TitleGroup[] }> {
  const r = emptyReport(parsed), skip = skipper(r), index = indexTitles(), groups: TitleGroup[] = [], lost: [TitleGroup, ImportItem][] = [];
  const planned = new Map<string, number[]>(); // plays this file would add, to spot repeats inside it
  const win = DUPLICATE_HOURS * 3600_000;
  for (const [n, i] of parsed.items.entries()) {
    if (n % 500 === 0) { progress(`Matched ${n} of ${parsed.items.length}`, (n / parsed.items.length) * 0.3); await pause(); }
    const g = index.of(i);
    if (groups[g]?.entries) { if (!i.unsupported) groups[g].entries++; continue; }
    const { row, how } = i.unsupported ? { row: undefined, how: 'id' as const } : matchTitle(input(i));
    groups[g] = { index: g, kind: i.kind, title: named(i) ?? 'Untitled', year: i.year ?? null, entries: i.unsupported ? 0 : 1, how, titleId: row?.id ?? null };
    if (how === 'none' || how === 'new') lost.push([groups[g], i]);
  }
  await findOnline(lost, (done) => progress(`Looked up ${done} of ${lost.length} titles online`, 0.3 + (done / lost.length) * 0.4));
  for (const [n, i] of parsed.items.entries()) {
    if (n % 200 === 0) { progress(`Checked ${n} of ${parsed.items.length}`, 0.7 + (n / parsed.items.length) * 0.3); await pause(); }
    const g = index.of(i);
    if (i.unsupported) { skip.add(i, i.unsupported); continue; }
    const group = groups[g]!;
    if (group.how === 'none') { skip.add(i, 'No match in the catalogue'); continue; }
    if (isPlay(i, parsed, o)) {
      const id = group.titleId;
      const ep = id && i.kind === 'show' ? get<{ id: number }>('SELECT id FROM episodes WHERE title_id = ? AND season = ? AND number = ?', id, i.season, i.episode)?.id : null;
      const canExist = id !== null && ep !== undefined;
      const key = `${id ?? `new${g}`}|${i.season}x${i.episode}`;
      const times = planned.get(key) ?? [];
      const t = Date.parse(i.watchedAt ?? i.ratedAt ?? now());
      const known = i.watchedAt
        ? times.some((x) => Math.abs(x - t) <= win) || (canExist && !!get('SELECT 1 FROM plays WHERE user_id = ? AND title_id = ? AND episode_id IS ? AND watched_at BETWEEN ? AND ?', userId, id, ep, new Date(t - win).toISOString(), new Date(t + win).toISOString()))
        : times.length > 0 || (canExist && !!get('SELECT 1 FROM plays WHERE user_id = ? AND title_id = ? AND episode_id IS ?', userId, id, ep));
      if (known) r.duplicates++; else { r.plays++; planned.set(key, [...times, t]); }
    }
    if (i.rating) r.ratings++;
    if (i.watchlistedAt) r.watchlist++;
    if (i.droppedAt) r.shows++;
    if (i.list) r.listItems++;
  }
  const played = new Set([...planned.keys()].map((k) => k.split('|')[0])), dropped = new Set(parsed.items.flatMap((i) => (i.droppedAt ? [index.of(i)] : [])));
  for (const i of parsed.items) {
    const g = index.of(i), id = groups[g]?.titleId ?? null;
    if (i.followedAt && !i.unsupported && groups[g]!.how !== 'none' && !played.has(String(id ?? `new${g}`)) && !dropped.has(g) && !(id && begun(userId, id))) r.watchlist++;
  }
  skip.finish();
  return { report: r, groups };
}

/** Other apps have shows that somebody follows. One that was never started goes on the watchlist; the others are in the library already. */
const begun = (userId: number, titleId: number) => !!get('SELECT 1 FROM plays WHERE user_id = ? AND title_id = ? UNION ALL SELECT 1 FROM user_titles WHERE user_id = ? AND title_id = ? AND dropped_at IS NOT NULL', userId, titleId, userId, titleId);

export const appendToList = (listId: number, titleId: number) =>
  run('INSERT INTO list_items SELECT ?, ?, coalesce((SELECT max(position) + 1 FROM list_items WHERE list_id = ?), 0), ? WHERE true ON CONFLICT DO NOTHING', listId, titleId, listId, now()).changes;

const FIELDS = ['watchlisted_at', 'dropped_at', 'rating', 'rated_at'] as const;
type State = Record<(typeof FIELDS)[number], string | number | null>;
const readState = (userId: number, titleId: number): State | null => get<State>(`SELECT ${FIELDS.join(', ')} FROM user_titles WHERE user_id = ? AND title_id = ?`, userId, titleId) ?? null;

/** Writes parsed items for one user, and records each change so it can be undone. Running the same import again adds nothing. */
export async function applyImport(importId: number, userId: number, parsed: Parsed, o: ImportOptions, choices: Choices, groups: TitleGroup[], progress: Progress = () => {}): Promise<ImportReport> {
  const r = emptyReport(parsed), skip = skipper(r), index = indexTitles();
  for (const i of parsed.items) index.of(i); // number the titles before the items are reordered below
  const lists = new Map<string, number>(), titles = new Map<number, number | undefined>();
  const remembered = new Set(all<{ title_id: number }>("SELECT title_id FROM import_changes WHERE import_id = ? AND type = 'state'", importId).map((x) => x.title_id));
  const log = (type: 'item' | 'list', titleId: number | null, listId: number) => run('INSERT INTO import_changes (import_id, type, title_id, list_id) VALUES (?, ?, ?, ?)', importId, type, titleId, listId);

  const listFor = (name: string, kind: Kind) => {
    const label = kind === 'show' ? `${name} (shows)` : name;
    const hit = get<{ id: number }>("SELECT id FROM lists WHERE user_id = ? AND name = ? AND kind = ? AND mode = 'static'", userId, label, kind);
    if (hit) return hit.id;
    const id = Number(run("INSERT INTO lists (user_id, name, mode, kind, feed_token, refreshed_at, created_at, updated_at) VALUES (?, ?, 'static', ?, ?, ?, ?, ?)", userId, label, kind, randomToken(18), now(), now(), now()).lastInsertRowid);
    log('list', null, id);
    return id;
  };
  const titleOf = (i: ImportItem): number | undefined => {
    const g = index.of(i);
    if (!titles.has(g)) {
      // What the preview showed is what is imported. A title matched by its own ID also gets the other IDs from the file.
      const known = groups[g], picked = choices[g] ?? (known?.how === 'guess' ? known.titleId : null);
      titles.set(g, picked ? get<Title>('SELECT * FROM titles WHERE id = ? AND kind = ?', picked, i.kind)?.id : resolveTitle({ ...input(i), ids: { ...i.ids, ...known?.ids }, year: i.year ?? known?.foundYear })?.id);
    }
    return titles.get(g);
  };
  const one = (i: ImportItem) => {
    if (i.unsupported) return skip.add(i, i.unsupported);
    if (choices[index.of(i)] === null) return skip.add(i, 'Left out by you');
    const id = titleOf(i);
    if (!id) return skip.add(i, 'No match in the catalogue');
    if (!remembered.has(id)) {
      remembered.add(id);
      run("INSERT INTO import_changes (import_id, type, title_id, before) VALUES (?, 'state', ?, ?)", importId, id, JSON.stringify(readState(userId, id)));
    }
    if (isPlay(i, parsed, o)) {
      const episode = i.kind === 'show' ? ensureEpisode(id, i.season!, i.episode!) : null;
      // Without a real date, one viewing is enough. Adding another on every run would inflate the history.
      const wanted = !!i.watchedAt || !get('SELECT 1 FROM plays WHERE user_id = ? AND title_id = ? AND episode_id IS ?', userId, id, episode);
      if (wanted && addPlay({ userId, titleId: id, episodeId: episode, at: i.watchedAt ?? i.ratedAt ?? now(), source: parsed.source.toLowerCase(), importId })) r.plays++; else r.duplicates++;
    }
    if (i.rating) { setState(userId, id, { rating: i.rating }, i.ratedAt); r.ratings++; }
    if (i.watchlistedAt) { setState(userId, id, { watchlist: true }, i.watchlistedAt); r.watchlist++; }
    if (i.droppedAt) { setState(userId, id, { dropped: true }, i.droppedAt); r.shows++; }
    if (i.list) {
      const lk = `${i.kind}|${i.list}`;
      if (!lists.has(lk)) lists.set(lk, listFor(i.list, i.kind));
      if (appendToList(lists.get(lk)!, id)) { r.listItems++; log('item', id, lists.get(lk)!); }
    }
  };
  // Watchlist entries go first, so that later viewings clear them.
  const items = [...parsed.items].sort((a, b) => +!!b.watchlistedAt - +!!a.watchlistedAt);
  for (let n = 0; n < items.length; n += 200) {
    tx(() => items.slice(n, n + 200).forEach(one));
    progress(`Imported ${Math.min(n + 200, items.length)} of ${items.length}`, n / items.length);
    await pause();
  }
  // Last, once every viewing is known.
  tx(() => {
    for (const i of parsed.items) {
      const id = i.followedAt && !i.unsupported && choices[index.of(i)] !== null ? titleOf(i) : undefined;
      if (id && !begun(userId, id)) { setState(userId, id, { watchlist: true }, i.followedAt); r.watchlist++; }
    }
  });
  tx(() => {
    for (const l of parsed.rules ?? []) {
      if (typeof l.name !== 'string' || get('SELECT 1 FROM lists WHERE user_id = ? AND name = ?', userId, l.name)) continue;
      // Links to other lists use IDs from the old server, so they are left out.
      const given = l.rules as { advanced?: Group } | null;
      const read = l.mode === 'smart' ? Rules.safeParse({ ...withCharts({ ...given, kind: l.kind }), fromLists: [], inLists: [], notInLists: [] }) : undefined;
      const rules = read?.data && { ...read.data, advanced: read.data.advanced ? withoutLists(read.data.advanced) : null };
      if (!rules && !(l.mode === 'remote' && typeof l.url === 'string' && (l.kind === 'movie' || l.kind === 'show'))) continue;
      const at = now();
      log('list', null, Number(run('INSERT INTO lists (user_id, name, mode, kind, rules, url, feed_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        userId, l.name.slice(0, 100), l.mode, rules?.kind ?? l.kind, rules ? JSON.stringify(rules) : null, rules ? null : l.url, randomToken(18), at, at).lastInsertRowid));
    }
  });
  sealImport(importId, userId);
  skip.finish();
  return r;
}

/** Notes how each title looked when the import ended, and forgets titles whose state it did not change. */
export function sealImport(importId: number, userId: number) {
  tx(() => {
    for (const c of all<{ id: number; title_id: number; before: string }>("SELECT id, title_id, before FROM import_changes WHERE import_id = ? AND type = 'state'", importId)) {
      const after = JSON.stringify(readState(userId, c.title_id));
      if (after === c.before) run('DELETE FROM import_changes WHERE id = ?', c.id); else run('UPDATE import_changes SET after = ? WHERE id = ?', after, c.id);
    }
  });
}

/** Takes an import back out. Anything changed by hand or by a later import since then is kept. */
export function undoImport(importId: number, userId: number) {
  return tx(() => {
    const plays = run('DELETE FROM plays WHERE import_id = ? AND user_id = ?', importId, userId).changes;
    const same = (a: State | null, b: State | null, f: (typeof FIELDS)[number]) => (a?.[f] ?? null) === (b?.[f] ?? null);
    for (const c of all<{ title_id: number; before: string; after: string | null }>("SELECT title_id, before, after FROM import_changes WHERE import_id = ? AND type = 'state' ORDER BY id DESC", importId)) {
      const before = JSON.parse(c.before) as State | null, after = JSON.parse(c.after ?? 'null') as State | null, current = readState(userId, c.title_id);
      const next = Object.fromEntries(FIELDS.map((f) => [f, current?.[f] ?? null])) as State;
      for (const f of ['watchlisted_at', 'dropped_at'] as const) if (same(current, after, f)) next[f] = before?.[f] ?? null;
      if (same(current, after, 'rating') && same(current, after, 'rated_at')) { next.rating = before?.rating ?? null; next.rated_at = before?.rated_at ?? null; }
      run('DELETE FROM user_titles WHERE user_id = ? AND title_id = ?', userId, c.title_id);
      if (next.watchlisted_at || next.dropped_at || next.rating) {
        run(`INSERT INTO user_titles (user_id, title_id, ${FIELDS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?)`, userId, c.title_id, ...FIELDS.map((f) => next[f]));
      }
    }
    for (const c of all<{ title_id: number; list_id: number }>("SELECT title_id, list_id FROM import_changes WHERE import_id = ? AND type = 'item'", importId)) {
      run('DELETE FROM list_items WHERE list_id = ? AND title_id = ? AND list_id IN (SELECT id FROM lists WHERE user_id = ?)', c.list_id, c.title_id, userId);
    }
    // Lists the import created go too, unless they have been added to or edited.
    run(`DELETE FROM lists WHERE user_id = ? AND updated_at = created_at AND id IN (SELECT list_id FROM import_changes WHERE import_id = ? AND type = 'list')
      AND (mode <> 'static' OR NOT EXISTS (SELECT 1 FROM list_items i WHERE i.list_id = lists.id))`, userId, importId);
    run('DELETE FROM import_changes WHERE import_id = ?', importId);
    return { plays };
  });
}
