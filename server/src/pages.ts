import { config } from './config.ts';
import { all, get, now, run, tx } from './db.ts';
import { errText, log } from './log.ts';
import { json } from './net.ts';
import type { Title } from './titles.ts';

/**
 * Where a title is on Rotten Tomatoes and Metacritic. Their scores come without an address, and one made up from the name would often be
 * another film's. Wikidata knows both by IMDb ID. It is only asked about IMDb IDs, never who wants to know.
 */
export interface Pages { tomatoes: string | null; metacritic: string | null }
type Known = Pick<Title, 'id' | 'kind' | 'imdb_id'>;
const DAY = 86400_000;
export const BATCH = 200;
const ID = /^tt\d{5,12}$/;
/** A season, or a page of the other kind, is not the title. */
const FORM = { tomatoes: { movie: /^m\/[\w-]+$/, show: /^tv\/[\w-]+$/ }, metacritic: { movie: /^movie\/[\w!+.-]+$/, show: /^tv\/[\w!+.-]+$/ } };

/** What was found is asked again after half a year, and what was missing after a month: new titles get their pages later. */
const FRESH = '(SELECT title_id FROM title_pages WHERE fetched_at > CASE WHEN tomatoes IS NULL OR metacritic IS NULL THEN @month ELSE @half END)';
const since = () => ({ month: new Date(Date.now() - 30 * DAY).toISOString(), half: new Date(Date.now() - 180 * DAY).toISOString() });

export async function findPages(titles: Known[]) {
  const ask = titles.filter((t) => ID.test(t.imdb_id ?? '')).slice(0, BATCH);
  if (!ask.length) return;
  const query = `SELECT ?i ?rt ?mc WHERE { VALUES ?i { ${ask.map((t) => `"${t.imdb_id}"`).join(' ')} } ?x wdt:P345 ?i . OPTIONAL { ?x wdt:P1258 ?rt } OPTIONAL { ?x wdt:P1712 ?mc } }`;
  const r = await json<{ results: { bindings: Record<'i' | 'rt' | 'mc', { value: string } | undefined>[] } }>(`${config.wikidataUrl}?format=json&query=${encodeURIComponent(query)}`, { timeout: 30_000, retries: 1 });
  const rows = Map.groupBy(r.results.bindings, (b) => b.i?.value);
  tx(() => {
    for (const t of ask) {
      const mine = rows.get(t.imdb_id!) ?? [];
      const pick = (k: 'rt' | 'mc', form: RegExp) => mine.map((b) => b[k]?.value).find((v) => v && form.test(v)) ?? null;
      run('INSERT INTO title_pages SELECT id, ?, ?, ? FROM titles WHERE id = ? ON CONFLICT DO UPDATE SET tomatoes = excluded.tomatoes, metacritic = excluded.metacritic, fetched_at = excluded.fetched_at',
        pick('rt', FORM.tomatoes[t.kind]), pick('mc', FORM.metacritic[t.kind]), now(), t.id);
    }
  });
}

/** For one title page. When Wikidata does not answer, what was known stays. */
export async function pagesOf(t: Title): Promise<Pages> {
  if (!get(`SELECT 1 FROM titles WHERE id = @id AND id IN ${FRESH}`, { id: t.id, ...since() })) await findPages([t]).catch((e) => log.warn('Could not ask Wikidata for pages', { title: t.title, error: errText(e) }));
  return get<Pages>('SELECT tomatoes, metacritic FROM title_pages WHERE title_id = ?', t.id) ?? { tomatoes: null, metacritic: null };
}

/** The ones among these titles that have not been looked up yet, or not for long. */
export const withoutPages = (ids: number[], limit: number) => all<Known>(`SELECT id, kind, imdb_id FROM titles WHERE id IN (SELECT value FROM json_each(@ids)) AND imdb_id IS NOT NULL AND id NOT IN ${FRESH} LIMIT @limit`, { ids: JSON.stringify(ids), limit, ...since() });
