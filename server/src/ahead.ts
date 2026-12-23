import fs from 'node:fs';
import { dirs } from './config.ts';
import { all } from './db.ts';
import { details } from './details.ts';
import { ageRatings, facets } from './facts.ts';
import type { JobContext } from './jobs.ts';
import { errText, log } from './log.ts';
import { poster, refreshShowOnce } from './metadata.ts';
import { BATCH, findPages, withoutPages } from './pages.ts';
import { hasTmdb } from './sources.ts';
import type { Title } from './titles.ts';

/** Work done before anybody asks, so that pages do not wait for other servers or for sums over the whole catalogue. */
const POSTERS = 8000; // about 600 MB in all
const DETAILS = 200; // for one run
const PAGES = 2000; // links for one run
const GIVE_UP = 3; // failures in a row: the other side is down, and the next run is soon enough
const WEEK = 7 * 86400_000;
const pause = () => new Promise((r) => setImmediate(r));

/** The choices in the filters, counted over every title. */
export async function countChoices() {
  facets(true);
  await pause();
  ageRatings('movie', 'US', true);
}

/** What somebody watches, plans to, or is shown on Home and in lists. */
const CLOSE = `SELECT title_id FROM suggestions UNION SELECT title_id FROM user_titles WHERE dropped_at IS NULL
  UNION SELECT title_id FROM plays WHERE watched_at > ? UNION SELECT title_id FROM list_items WHERE position < 60 UNION SELECT title_id FROM chart_titles WHERE rank <= 60`;
const month = () => new Date(Date.now() - 30 * 86400_000).toISOString();

/** Links to Rotten Tomatoes and Metacritic, many titles to a question. */
async function linkAhead(c: JobContext) {
  const want = withoutPages(all<{ id: number }>(`SELECT title_id id FROM (${CLOSE})`, month()).map((x) => x.id), PAGES);
  try {
    for (let i = 0; i < want.length && !c.stopping(); i += BATCH) await findPages(want.slice(i, i + BATCH));
  } catch (e) { log.warn('Could not ask Wikidata for pages', { error: errText(e) }); }
}

export async function getAhead(c: JobContext) {
  await countChoices();
  await linkAhead(c);
  if (!hasTmdb()) return { posters: 0, titles: 0 };
  // Titles somebody is likely to open next, without what was read this week.
  const old = new Date(Date.now() - WEEK).toISOString();
  const open = all<Title>(`SELECT t.* FROM titles t LEFT JOIN title_details d ON d.title_id = t.id WHERE t.id IN (${CLOSE}) AND (d.title_id IS NULL OR d.fetched_at < ?) ORDER BY d.title_id IS NOT NULL, t.trend DESC LIMIT ?`, month(), old, DETAILS);
  let titles = 0, posters = 0, failed = 0;
  for (const t of open) {
    if (c.stopping()) return { posters, titles };
    if (failed >= GIVE_UP) break;
    const { problem } = await details(t);
    const ok = !problem && (t.kind === 'movie' || !!t.meta_refreshed_at || await refreshShowOnce(t).then(() => true, () => false));
    failed = ok ? 0 : failed + 1;
    c.progress(`Read ${++titles} of ${open.length} titles`, (titles / open.length) * 0.3);
  }
  failed = 0;
  const have = new Set(fs.readdirSync(dirs().images).map((f) => Number(f.split('.')[0])));
  const top = (by: string) => all<{ id: number }>(`SELECT id FROM titles WHERE kind = 'movie' ORDER BY ${by} DESC LIMIT ?`, POSTERS / 4).concat(all(`SELECT id FROM titles WHERE kind = 'show' ORDER BY ${by} DESC LIMIT ?`, POSTERS / 4));
  const want = [...new Set([...all<{ id: number }>(`SELECT title_id id FROM (${CLOSE})`, month()), ...top('trend'), ...top('votes')].map((x) => x.id))].slice(0, POSTERS).filter((id) => !have.has(id));
  const total = want.length;
  // A few at a time, which leaves most of the room for somebody looking at a page.
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let id = want.shift(); id !== undefined && !c.stopping() && failed < GIVE_UP * 3; id = want.shift()) {
      const [t] = all<Title>('SELECT * FROM titles WHERE id = ? AND poster_url IS NOT NULL', id);
      if (t) { if (await poster(t)) { posters++; failed = 0; } else failed++; }
      c.progress(`Fetched ${posters.toLocaleString('en')} posters`, 0.3 + 0.7 * (1 - want.length / total));
    }
  }));
  return { posters, titles };
}
