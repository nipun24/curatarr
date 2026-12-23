import { all, run } from './db.ts';
import { norm } from './titles.ts';

export type MediaServer = 'plex' | 'jellyfin';
interface Missed { type: string; title: string; season: number | null; number: number | null; viewed_at: number; name: string | null; user_id: number | null }
/**
 * Plays that could not be identified, one row for each film or show. Left out is what was dismissed, and what the same person
 * marked by hand under the same name after that play. Other viewings do not count: they may be of a film that shares the name.
 */
export function missedPlays(server: MediaServer) {
  const byHand = new Map<string, { season: number | null; number: number | null; at: number }[]>();
  const marked = (m: Missed) => {
    if (!m.user_id) return false;
    const kind = m.type === 'movie' ? 'movie' : 'show', name = norm(m.title), key = `${m.user_id} ${kind} ${name}`;
    let plays = byHand.get(key);
    if (!plays) byHand.set(key, plays = all<{ season: number | null; number: number | null; created_at: string }>(
      `SELECT e.season, e.number, p.created_at FROM titles t JOIN plays p ON p.title_id = t.id AND p.user_id = ? LEFT JOIN episodes e ON e.id = p.episode_id
       WHERE t.kind = ? AND (t.norm = ? OR t.norm_original = ?) AND p.source = 'manual'`, m.user_id, kind, name, name).map((p) => ({ season: p.season, number: p.number, at: Date.parse(p.created_at) / 1000 })));
    return plays.some((p) => p.at >= m.viewed_at && (kind === 'movie' || (p.season === m.season && p.number === m.number)));
  };
  const open = all<Missed>(`SELECT m.*, a.name, a.user_id FROM ${server}_missed m LEFT JOIN ${server}_accounts a ON a.account_id = m.account_id WHERE m.dismissed = 0 ORDER BY m.viewed_at DESC`).filter((m) => !marked(m));
  const items = new Map<string, { type: string; title: string; plays: number; season: number | null; number: number | null; lastAt: number; accounts: Set<string> }>();
  for (const m of open) {
    const key = `${m.type} ${m.title}`, x = items.get(key) ?? { type: m.type, title: m.title, plays: 0, season: m.season, number: m.number, lastAt: m.viewed_at, accounts: new Set<string>() };
    x.plays++;
    if (m.name) x.accounts.add(m.name);
    items.set(key, x);
  }
  return { total: open.length, items: [...items.values()].slice(0, 200).map((x) => ({ ...x, accounts: [...x.accounts].join(', ') })) };
}
/** Only for the plays there are now, so a new one with the same name still shows up. */
export const dismissMissed = (server: MediaServer, type: string, title: string, on: boolean) => run(`UPDATE ${server}_missed SET dismissed = ? WHERE type = ? AND title = ?`, +on, type, title);
