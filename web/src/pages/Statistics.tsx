import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, num } from '../api.ts';
import { Empty, Head, Load } from '../ui.tsx';

interface Stats {
  /** The year these numbers are for. While another year loads, the previous numbers stay up with their own labels. */
  year?: number;
  years: number[]; totals: { movies: number; episodes: number; minutes: number; unknownRuntime: number; activeDays: number; shows: number };
  from: string; to: string; today: string; days: { date: string; plays: number }[]; genres: { name: string; plays: number }[]; shows: Entry[]; rewatched: Entry[];
}
interface Entry { id: number; title: string; plays: number; minutes: number }
const utc = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { ...o, timeZone: 'UTC' });
const hours = (m: number) => `${num(Math.round(m / 60))} h`;

function useTip() {
  const box = useRef<HTMLDivElement>(null);
  const [tip, set] = useState<{ x: number; y: number; body: ReactNode }>();
  const on = (body: ReactNode) => {
    const show = (e: { currentTarget: Element }) => { const a = e.currentTarget.getBoundingClientRect(), b = box.current!.getBoundingClientRect(); set({ x: Math.min(Math.max(a.left + a.width / 2 - b.left, 70), b.width - 70), y: a.top - b.top, body }); };
    return { onPointerEnter: show, onFocus: show, onPointerLeave: () => set(undefined), onBlur: () => set(undefined) };
  };
  return { box, on, tip: tip && <div className="tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>{tip.body}</div> };
}
const Table = ({ head, rows }: { head: string[]; rows: (string | number)[][] }) => <details className="data"><summary className="small soft">Show as a table</summary><div className="scroll"><table className="table num"><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r) => <tr key={r[0]}>{r.map((c, i) => <td key={i}>{typeof c === 'number' ? num(c) : c}</td>)}</tr>)}</tbody></table></div></details>;

const DAY = 864e5;
/** One square per day and one column per week, like GitHub's contribution graph. */
function History({ s }: { s: Stats }) {
  const { box, on, tip } = useTip();
  const scroll = useRef<HTMLDivElement>(null);
  // On a narrow screen the past year starts at its recent end. A chosen year starts in January.
  useEffect(() => { if (scroll.current) scroll.current.scrollLeft = s.year ? 0 : scroll.current.scrollWidth; }, [s.year, s.from]);
  const by = new Map(s.days.map((d) => [d.date, d.plays]));
  const max = Math.max(...s.days.map((d) => d.plays), 1), total = s.days.reduce((n, d) => n + d.plays, 0);
  // Four steps by share of the busiest day. Small numbers get a step each, so one and two never look the same.
  const step = (n: number) => (!n ? 0 : max <= 4 ? n : Math.ceil((n / max) * 4));
  const first = Date.parse(s.from), lead = new Date(first).getUTCDay(), length = (Date.parse(s.to) - first) / DAY + 1;
  const week = (i: number) => Math.floor((i + lead) / 7) + 2, weeks = week(length - 1) - 1;
  const days = Array.from({ length }, (_, i) => { const at = new Date(first + i * DAY); return { i, at, key: at.toISOString().slice(0, 10) }; });
  const full = utc({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), short = utc({ month: 'short' }), weekday = utc({ weekday: 'short' });
  // A month is named above its first full week. The last columns have no room for a name.
  const months = days.filter((d) => d.at.getUTCDate() === 1 && week(d.i) < weeks);
  const title = `${num(total)} ${total === 1 ? 'viewing' : 'viewings'} in ${s.year ?? 'the past year'}`;
  return <div className="panel"><h2 style={{ marginBottom: 14 }}>{title}</h2>
    <div ref={box} style={{ position: 'relative' }}><div className="history-scroll" ref={scroll}><div className="history small soft" role="img" aria-label={`${title}, on ${s.days.length} days. The busiest day had ${s.days.length ? max : 0}.`} style={{ gridTemplateColumns: `auto repeat(${weeks}, minmax(11px, 1fr))` }}>
      <span className="weekday" style={{ gridRow: 1 }} />{months.map((d) => <span key={d.key} className="month" style={{ gridColumn: week(d.i) }}>{short.format(d.at)}</span>)}
      {[1, 3, 5].map((n) => <span key={n} className="weekday" style={{ gridRow: n + 2 }}>{weekday.format(new Date(Date.UTC(2023, 0, 1 + n)))}</span>)}
      {days.map((d) => { const n = by.get(d.key) ?? 0; return d.key > s.today && !n ? null : <i key={d.key} className={`heat h${step(n)}`} style={{ gridColumn: week(d.i), gridRow: d.at.getUTCDay() + 2 }} {...on(<><b>{n ? `${num(n)} ${n === 1 ? 'viewing' : 'viewings'}` : 'No viewings'}</b><br />{full.format(d.at)}</>)} />; })}
    </div></div>{tip}</div>
    <div className="legend small soft"><span>Less</span>{[0, 1, 2, 3, 4].map((n) => <i key={n} className={`heat h${n}`} />)}<span>More</span></div>
    {s.days.length > 0 && <Table head={['Date', 'Viewings']} rows={s.days.map((d) => [d.date, d.plays])} />}</div>;
}

interface Slice { key: string | number; name: string; to?: string; n: number }
const SLICES = 6;
/** The largest six get a slice each and the rest share a grey one, as more colours would be hard to tell apart. */
function Pie({ title, note, rows, total, unit, rest }: { title: string; note: string; rows: Slice[]; total: number; unit: string; rest: string }) {
  const { box, on, tip } = useTip();
  const [hot, setHot] = useState<Slice['key']>();
  const main = rows.slice(0, SLICES), left = total - main.reduce((n, r) => n + r.n, 0);
  const slices: (Slice & { color: string })[] = main.map((r, i) => ({ ...r, color: `var(--s${i + 1})` }));
  if (left > 0) slices.push({ key: 'rest', name: rest, n: left, color: 'var(--ahead)' });
  const share = (n: number) => { const p = (n / total) * 100; return p < 1 ? '<1%' : `${Math.round(p)}%`; };
  const at = (f: number) => `${(Math.sin(f * 2 * Math.PI) * 100).toFixed(3)} ${(-Math.cos(f * 2 * Math.PI) * 100).toFixed(3)}`;
  let from = 0;
  return <div className="panel"><h2 style={{ marginBottom: 4 }}>{title}</h2><p className="small soft" style={{ marginBottom: 16 }}>{note}</p>
    <div className="pie" ref={box} onPointerLeave={() => setHot(undefined)}><svg viewBox="-102 -102 204 204" role="img" aria-label={`${title}: ${slices.map((x) => `${x.name} ${share(x.n)}`).join(', ')}`}>{slices.map((x) => {
      const a = from, b = (from += x.n / total);
      return <path key={x.key} d={slices.length === 1 ? 'M0 -100A100 100 0 1 1 0 100A100 100 0 1 1 0 -100Z' : `M0 0L${at(a)}A100 100 0 ${b - a > .5 ? 1 : 0} 1 ${at(b)}Z`} fill={x.color} className={hot !== undefined && hot !== x.key ? 'dim' : undefined} onPointerMove={() => setHot(x.key)} {...on(<><b>{x.name}</b><br />{num(x.n)} {unit}, {share(x.n)}</>)} />;
    })}</svg>
      <ul>{slices.map((x) => <li key={x.key} className={hot !== undefined && hot !== x.key ? 'dim' : undefined} onPointerEnter={() => setHot(x.key)}><i style={{ background: x.color }} /><span>{x.to ? <Link to={x.to}>{x.name}</Link> : x.name}</span><b className="num">{num(x.n)}</b><span className="soft num">{share(x.n)}</span></li>)}</ul>{tip}</div>
    {rows.length > SLICES && <Table head={['Name', unit[0]!.toUpperCase() + unit.slice(1)]} rows={rows.map((r) => [r.name, r.n])} />}</div>;
}

const Bars = ({ title, note, rows }: { title: string; note?: string; rows: { key: string | number; name: ReactNode; n: number; detail?: string }[] }) => {
  const max = Math.max(...rows.map((r) => r.n), 1);
  return <div className="panel"><h2 style={{ marginBottom: note ? 4 : 14 }}>{title}</h2>{note && <p className="small soft" style={{ marginBottom: 12 }}>{note}</p>}<div className="bars">{rows.map((r) => <div key={r.key} title={r.detail}><span className="ep">{r.name}</span><span className="track"><i style={{ width: `${(r.n / max) * 100}%` }} /></span><b className="num">{num(r.n)}</b></div>)}</div></div>;
};
const entries = (xs: Entry[]) => xs.map((x) => ({ key: x.id, name: <Link to={`/title/${x.id}`}>{x.title}</Link>, n: x.plays, detail: x.minutes ? hours(x.minutes) : undefined }));

export function Statistics() {
  const [year, setYear] = useState<number>();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const q = useQuery({ queryKey: ['statistics', year], queryFn: async (): Promise<Stats> => ({ ...(await api<Stats>(`statistics?${new URLSearchParams({ zone, ...(year ? { year: String(year) } : {}) })}`)), year }), placeholderData: keepPreviousData });
  return <Load q={q}>{(s) => {
    const t = s.totals, tags = s.genres.reduce((n, g) => n + g.plays, 0);
    return <><Head title="Statistics">{s.years.length > 0 && <select aria-label="Period" style={{ width: 'auto' }} value={year ?? ''} onChange={(e) => setYear(Number(e.target.value) || undefined)}><option value="">All years</option>{s.years.map((y) => <option key={y} value={y}>{y}</option>)}</select>}</Head>
      {!s.years.length ? <Empty title="No viewings yet" text="Charts appear here once you mark something watched, import your history, or connect Plex or Jellyfin."><Link className="btn main" to="/import">Import history</Link></Empty> : <div className={`stack ${q.isPlaceholderData ? 'skeleton' : ''}`} style={{ gap: 18, gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <dl className="figures"><div><dt>Time watched</dt><dd>{hours(t.minutes)}</dd></div><div><dt>Episodes</dt><dd>{num(t.episodes)}</dd></div><div><dt>Movies</dt><dd>{num(t.movies)}</dd></div><div><dt>Shows</dt><dd>{num(t.shows)}</dd></div><div><dt>Days with a viewing</dt><dd>{num(t.activeDays)}</dd></div></dl>
        {t.unknownRuntime > 0 && <p className="small soft">{num(t.unknownRuntime)} viewings have no known runtime, so they are missing from the time watched.</p>}
        <History s={s} />
        <div className="two wide">{tags > 0 && <Pie title="Genres" note="A title counts once for each of its genres." unit="viewings" rest="Other genres" total={tags} rows={s.genres.map((g) => ({ key: g.name, name: g.name, n: g.plays }))} />}
          {s.shows.length > 0 && <Pie title="Most watched shows" note="Share of all episodes watched." unit="episodes" rest="Other shows" total={t.episodes} rows={s.shows.map((x) => ({ key: x.id, name: x.title, to: `/title/${x.id}`, n: x.plays }))} />}
          {s.rewatched.length > 0 && <Bars title="Movies watched again" rows={entries(s.rewatched)} />}</div>
      </div>}</>;
  }}</Load>;
}
