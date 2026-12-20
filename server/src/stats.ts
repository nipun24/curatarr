import { db } from './db.ts';

/** Works in the viewer's own time zone, so an evening viewing counts for that evening. */
function localClock(zone: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const offsets = new Map<string, number>();
  return (iso: string) => {
    const hour = iso.slice(0, 13);
    let off = offsets.get(hour);
    if (off === undefined) {
      const at = Date.parse(`${hour}:00:00Z`);
      const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)])) as Record<string, number>;
      offsets.set(hour, (off = Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute) - at));
    }
    return new Date(Date.parse(iso) + off).toISOString().slice(0, 10);
  };
}
const top = <T extends { plays: number; title: string }>(m: Map<number, T>, n: number) => [...m.values()].sort((a, b) => b.plays - a.plays || a.title.localeCompare(b.title)).slice(0, n);

export function statistics(userId: number, zone: string, year?: number) {
  const day = localClock(zone);
  const years = new Set<number>();
  const days = new Map<string, number>(), genres = new Map<string, number>();
  const shows = new Map<number, { id: number; title: string; plays: number; minutes: number }>(), movies = new Map<number, { id: number; title: string; plays: number; minutes: number }>();
  const totals = { movies: 0, episodes: 0, minutes: 0, unknownRuntime: 0, activeDays: 0, shows: 0 };
  const rows = db.prepare(`SELECT p.watched_at at, p.episode_id ep, t.id, t.title, t.genres, coalesce(e.runtime, t.runtime) minutes
    FROM plays p JOIN titles t ON t.id = p.title_id LEFT JOIN episodes e ON e.id = p.episode_id WHERE p.user_id = ?`);
  for (const r of rows.iterate(userId) as Iterable<{ at: string; ep: number | null; id: number; title: string; genres: string; minutes: number | null }>) {
    const d = day(r.at), y = Number(d.slice(0, 4));
    years.add(y);
    if (year && y !== year) continue;
    days.set(d, (days.get(d) ?? 0) + 1);
    totals[r.ep === null ? 'movies' : 'episodes']++;
    if (r.minutes) totals.minutes += r.minutes; else totals.unknownRuntime++;
    for (const g of r.genres.split('|')) if (g) genres.set(g, (genres.get(g) ?? 0) + 1);
    const into = r.ep === null ? movies : shows, x = into.get(r.id) ?? { id: r.id, title: r.title, plays: 0, minutes: 0 };
    x.plays++; x.minutes += r.minutes ?? 0;
    into.set(r.id, x);
  }
  totals.activeDays = days.size;
  totals.shows = shows.size;
  // The history grid covers the chosen year, or the past year when all years are shown.
  const today = day(new Date().toISOString());
  const from = year ? `${year}-01-01` : new Date(Date.parse(today) - 365 * 86400_000).toISOString().slice(0, 10), to = year ? `${year}-12-31` : today;
  return {
    years: [...years].sort((a, b) => b - a), totals, from, to, today,
    days: [...days].filter(([d]) => d >= from && d <= to).map(([date, plays]) => ({ date, plays })).sort((a, b) => a.date.localeCompare(b.date)),
    genres: [...genres].map(([name, plays]) => ({ name, plays })).sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name)),
    shows: top(shows, 10), rewatched: top(new Map([...movies].filter(([, m]) => m.plays > 1)), 10),
  };
}
