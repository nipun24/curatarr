import { all, run } from './db.ts';
import { hasTmdb, tmdb } from './sources.ts';
import { matchTitle, norm, resolveTitle, type Kind, type Title } from './titles.ts';

/**
 * Finds what people most likely mean. Popularity counts for most, and an exact name for a little, so that "doomsday"
 * leads to the film everybody is talking about and not to an unknown one that is called just that.
 */
interface Hit extends Title { rest: number }
interface Query { kind?: Kind; userId?: number; limit: number }
const WORDS = /[\p{L}\p{N}]+/gu;
const NOISE = new Set(['the', 'a', 'an', 'of', 'and', 'movie', 'film', 'show', 'series', 'season', 'tv']);
const wordsOf = (q: string) => (q.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(WORDS) ?? []).slice(0, 10);

function find(words: string[], o: Query, year?: number): Hit[] {
  if (!words.length) return [];
  const name = norm(words.join(''));
  // The user's own shows come up sooner, as those are what they track most.
  const mine = o.userId === undefined ? '0' : '(t.id IN (SELECT title_id FROM user_titles WHERE user_id = @user AND dropped_at IS NULL UNION SELECT title_id FROM plays WHERE user_id = @user AND episode_id IS NOT NULL)) * 3';
  const rest = `(t.norm = @name OR coalesce(t.norm_original, '') = @name) * 3 + (substr(t.norm, 1, length(@name)) = @name) + min(ln(t.trend + 1) / 4, 2) + (coalesce(t.year, 0) >= @recent) * 1.5 + ${mine}`;
  const only = `${o.kind ? 'AND t.kind = @kind' : ''} ${year ? 'AND t.year = @year' : ''}`;
  const pick = (from: string) => all<Hit>(`SELECT t.*, ${rest} rest FROM ${from} ${only} ORDER BY ln(t.votes + 1) + rest DESC LIMIT 80`,
    { name, end: `${name}\u{10ffff}`, recent: new Date().getUTCFullYear() - 1, match: words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' '), kind: o.kind, year, user: o.userId });
  // The second way finds names written differently: "spiderman" for "Spider-Man", or "dont" for "Don't".
  return unique([...pick('titles_fts f JOIN titles t ON t.id = f.rowid WHERE titles_fts MATCH @match'), ...(name.length > 2 ? pick('titles t WHERE t.norm >= @name AND t.norm < @end') : [])]);
}
const unique = <T extends { id: number }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()];

/** How many letters to change, add, drop or swap to get from one word to the other, up to `max`. */
function distance(a: string, b: string, max: number) {
  let two: number[] = [], one = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(one[j]! + 1, row[j - 1]! + 1, one[j - 1]! + +(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, two[j - 2]! + 1);
    }
    if (Math.min(...row) > max) return max + 1;
    two = one; one = row;
  }
  return one[b.length]!;
}
/** The common word closest to a rare or unknown one. The first letter is taken to be right. */
function correct(w: string): string {
  if (w.length < 4 || /\d/.test(w)) return w;
  run('CREATE VIRTUAL TABLE IF NOT EXISTS temp.title_words USING fts5vocab(main, titles_fts, row)');
  const max = w.length > 7 ? 2 : 1;
  const near = all<{ term: string; doc: number }>('SELECT term, doc FROM temp.title_words WHERE term >= ? AND term < ? AND length(term) BETWEEN ? AND ?', w[0], `${w[0]}\u{10ffff}`, w.length - max, w.length + max);
  const own = near.find((x) => x.term === w)?.doc ?? 0;
  const best = near.flatMap((x) => { const d = x.term === w ? 0 : distance(w, x.term, max); return d && d <= max && x.doc > own * 10 ? [{ ...x, d }] : []; })
    .sort((a, b) => a.d - b.d || b.doc - a.doc)[0];
  return best?.term ?? w;
}

const fame = (votes: number, heat = 0) => Math.max(Math.log(votes + 1), 3.2 * Math.log(heat + 1));
const finish = (hits: { t: Hit; score: number }[], limit: number): Title[] => unique(hits.sort((a, b) => b.score - a.score || b.t.votes - a.t.votes).map((x) => x.t)).slice(0, limit).map(({ rest: _, ...t }) => t);

function gather(q: string, o: Query) {
  const words = wordsOf(q), year = words.length > 1 && /^(19|20)\d\d$/.test(words.at(-1)!) ? Number(words.at(-1)) : undefined;
  const hits = [...(year ? find(words.slice(0, -1), o, year).map((t) => ({ t, bonus: 6 })) : []), ...find(words, o).map((t) => ({ t, bonus: 0 }))];
  if (!hits.some((x) => x.t.votes > 500)) {
    const plain = words.filter((w) => !NOISE.has(w)), fixed = (hits.length || !plain.length ? words : plain).map(correct);
    if (fixed.join(' ') !== words.join(' ')) hits.push(...find(fixed, o).map((t) => ({ t, bonus: -1 })));
  }
  return hits;
}
/** Searches the catalogue alone. */
export function search(q: string, kind: Kind | undefined, limit: number, userId?: number): Title[] {
  const id = q.match(/tt\d{5,}/)?.[0];
  if (id) return all<Title>('SELECT * FROM titles WHERE imdb_id = ?', id);
  return finish(gather(q, { kind, limit, userId }).map(({ t, bonus }) => ({ t, score: fame(t.votes) + t.rest + bonus })), limit);
}

// ---- What is popular right now, from TMDB ----
interface Hot { id: number; kind: Kind; title: string; year?: number; heat: number; votes: number }
const WAIT = 700;
const kept = new Map<string, { at: number; hot: Promise<Hot[]> }>();
let resting = 0;
function askTmdb(q: string): Promise<Hot[]> {
  const key = wordsOf(q).join(' '), had = kept.get(key);
  if (had && Date.now() - had.at < 600_000) return had.hot;
  const hot = tmdb<{ results?: any[] }>(`/search/multi?query=${encodeURIComponent(q.trim().slice(0, 100))}`).then((r) => (r.results ?? []).filter((x) => x.media_type === 'movie' || x.media_type === 'tv').map((x): Hot => ({
    id: x.id, kind: x.media_type === 'tv' ? 'show' : 'movie', title: x.title ?? x.name, year: Number(String(x.release_date ?? x.first_air_date ?? '').slice(0, 4)) || undefined, heat: Number(x.popularity) || 0, votes: x.vote_count ?? 0,
  })));
  hot.catch(() => { kept.delete(key); resting = Date.now() + 60_000; });
  kept.set(key, { at: Date.now(), hot });
  if (kept.size > 300) kept.delete(kept.keys().next().value!);
  return hot;
}
/**
 * Searches the catalogue, with TMDB's popularity to tell new releases apart: they have few votes on IMDb at first.
 * TMDB gets a moment to answer. Without it, or when it is slow, the catalogue alone decides.
 */
export async function searchBest(q: string, kind: Kind | undefined, limit: number, userId: number): Promise<Title[]> {
  if (/tt\d{5,}/.test(q) || wordsOf(q).join('').length < 2 || !hasTmdb() || Date.now() < resting) return search(q, kind, limit, userId);
  let timer: NodeJS.Timeout | undefined;
  const hot = await Promise.race([askTmdb(q).catch(() => []), new Promise<Hot[]>((r) => { timer = setTimeout(r, WAIT, []); })]);
  clearTimeout(timer);
  const heat = new Map<number, number>(), extra: Hit[] = [];
  for (const h of hot) {
    if (kind && h.kind !== kind) continue;
    const input = { kind: h.kind, ids: { tmdb: h.id }, title: h.title, year: h.year };
    // A title the catalogue left out can still be tracked, if enough people know it.
    const t = matchTitle(input).row ?? (h.votes >= 10 ? resolveTitle(input) : undefined);
    if (!t) continue;
    heat.set(t.id, Math.max(h.heat, heat.get(t.id) ?? 0));
    extra.push({ ...t, rest: (t.year ?? 0) >= new Date().getUTCFullYear() - 1 ? 1.5 : 0 });
  }
  return finish([...gather(q, { kind, limit, userId }), ...extra.map((t) => ({ t, bonus: 0 }))].map(({ t, bonus }) => ({ t, score: fame(t.votes, heat.get(t.id)) + t.rest + bonus })), limit);
}
