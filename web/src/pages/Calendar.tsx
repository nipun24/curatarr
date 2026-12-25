import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, code, fmtDay, type Episode } from '../api.ts';
import { Empty, Head, Load, Poster } from '../ui.tsx';

type Up = Episode & { titleId: number; show: string };
/** Episodes of one show on one day, such as a whole season released at once. */
interface Drop { key: string; titleId: number; show: string; day: Date; label: string; first: Up; count: number }

const localDay = (s: string) => { const d = new Date(s); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const monthOf = (d: Date) => d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

function group(eps: Up[]) {
  // The server reads a day either side, as days begin at a different time here. A show's episodes of one day are kept together.
  const today = localDay(new Date().toISOString()), end = +today + 30 * 864e5, drops: Drop[] = [];
  const kept = eps.map((e) => ({ e, day: localDay(e.airDate!) })).filter(({ day }) => +day >= +today && +day < end)
    .sort((a, b) => +a.day - +b.day || a.e.show.localeCompare(b.e.show) || a.e.season - b.e.season || a.e.number - b.e.number);
  for (const { e, day } of kept) {
    const last = drops.at(-1);
    if (last && last.titleId === e.titleId && +last.day === +day) { last.count++; continue; }
    drops.push({ key: `${e.titleId}-${e.id}`, titleId: e.titleId, show: e.show, day, label: fmtDay(e.airDate!), first: e, count: 1 });
  }
  const months = new Map<string, Drop[]>();
  for (const d of drops) { const m = monthOf(d.day); months.set(m, [...(months.get(m) ?? []), d]); }
  return [...months];
}

function Item({ d }: { d: Drop }) {
  const e = d.first;
  return <Link className="card airs" to={`/title/${d.titleId}`}>
    <Poster id={d.titleId} title={d.show} />
    <div className={`when small num ${d.label === 'Today' ? 'now' : ''}`}>{d.label}</div>
    <div className="name">{d.show}</div>
    <div className="meta num small"><b>{code(e.season, e.number)}</b> <span className="soft">{d.count > 1 ? `and ${d.count - 1} more` : e.name}</span></div>
  </Link>;
}

/** The next 30 days of the shows somebody watches or plans to watch, by month. */
export function Calendar() {
  const q = useQuery({ queryKey: ['calendar'], queryFn: () => api<Up[]>('calendar') });
  return <><Head title="Calendar" sub="New episodes of your shows in the next 30 days." />
    <Load q={q}>{(eps) => eps.length
      ? group(eps).map(([month, drops]) => <section key={month}><h2 className="month">{month}</h2><div className="grid">{drops.map((d) => <Item key={d.key} d={d} />)}</div></section>)
      : <Empty title="Nothing in the next 30 days" text="Episodes appear here once you watch a show that is still running, or put it on your watchlist." />}</Load></>;
}
