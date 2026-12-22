import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Link, NavLink, useParams } from 'react-router';
import { api, code, fmtDay, num, type Title } from '../api.ts';
import { Empty, Grid, Head, Load, Poster, Seg, useKept, usePageName, useRemovePlays } from '../ui.tsx';

type Show = Title & { aired: number; watchedCount: number; state: 'watching' | 'caught-up' | 'finished' | 'dropped' };
const TABS = [['shows', 'Shows'], ['movies', 'Movies'], ['watchlist', 'Watchlist'], ['history', 'History']] as const;
const Start = ({ text }: { text: string }) => <Empty title="Nothing here yet" text={text}><Link className="btn main" to="/discover">Find something</Link><Link className="btn" to="/import">Import history</Link></Empty>;

export function LibraryPage() {
  const { tab = 'shows' } = useParams();
  usePageName(tab === 'shows' ? 'Library' : TABS.find(([t]) => t === tab)?.[1]);
  return <><Head title="Library"><Link className="btn phone" to="/calendar">Calendar</Link><Link className="btn phone" to="/statistics">Statistics</Link></Head><div className="seg" style={{ marginBottom: 26 }}>{TABS.map(([t, l]) => <NavLink key={t} to={`/library/${t}`} className={() => (t === tab ? 'active' : '')}>{l}</NavLink>)}</div>
    {tab === 'movies' ? <Movies /> : tab === 'watchlist' ? <Watchlist /> : tab === 'history' ? <History /> : <Shows />}</>;
}
function Shows() {
  const q = useQuery({ queryKey: ['shows'], queryFn: () => api<Show[]>('library/shows') });
  const [f, setF] = useKept<Show['state'] | 'all'>('library.progress', 'all');
  const [n, setN] = useKept('library.shown', 90);
  return <Load q={q}>{(d) => {
    if (!d.length) return <Start text="Shows appear once you watch an episode or follow them." />;
    const count = (s: string) => d.filter((x) => x.state === s).length;
    const hit = d.filter((x) => f === 'all' || x.state === f);
    return <div className="stack" style={{ gap: 22 }}><div><Seg label="Progress" value={f} onChange={(v) => { setF(v); setN(90); }} options={[['all', `All ${d.length}`], ['watching', `Watching ${count('watching')}`], ['caught-up', `Caught up ${count('caught-up')}`], ['finished', `Finished ${count('finished')}`], ['dropped', `Dropped ${count('dropped')}`]]} /></div>
      <Grid items={hit.slice(0, n)} extra={(t) => { const s = t as Show; return <div className="small soft num">{s.watchedCount} of {s.aired} episodes<div className="bar" style={{ marginTop: 4 }}><i style={{ width: `${s.aired ? (s.watchedCount / s.aired) * 100 : 0}%` }} /></div></div>; }} />
      {hit.length > n && <div className="more"><button className="btn" onClick={() => setN(n + 120)}>Show more</button></div>}</div>;
  }}</Load>;
}
const pages = (key: string, size: number) => ({ queryKey: [key], queryFn: ({ pageParam }: { pageParam: number }) => api<{ total: number; items: any[] }>(`library/${key}?page=${pageParam}&size=${size}`), initialPageParam: 1, getNextPageParam: (l: { total: number }, p: unknown[]) => (p.length * size < l.total ? p.length + 1 : undefined) });
function Movies() {
  const q = useInfiniteQuery(pages('movies', 60));
  return <Load q={q}>{(d) => d.pages[0]!.total ? <><p className="soft" style={{ marginBottom: 16 }}>{num(d.pages[0]!.total)} watched</p><Grid items={d.pages.flatMap((p) => p.items)} />{q.hasNextPage && <div className="more"><button className="btn" onClick={() => void q.fetchNextPage()}>Show more</button></div>}</> : <Start text="Movies appear once you mark them watched." />}</Load>;
}
function Watchlist() {
  const q = useQuery({ queryKey: ['watchlist'], queryFn: () => api<Title[]>('library/watchlist') });
  return <Load q={q}>{(d) => d.length ? <Grid items={d} /> : <Start text="Save titles for later with the bookmark on any poster." />}</Load>;
}
interface Play { id: number; watchedAt: string; source: string; titleId: number; title: string; kind: string; year: number | null; season: number | null; number: number | null }
/** Plays of one title on one day, such as an evening of episodes, newest first. */
interface Sitting { key: string; titleId: number; title: string; day: Date; plays: Play[] }

function sittings(plays: Play[]) {
  const all: Sitting[] = [];
  for (const p of plays) {
    const d = new Date(p.watchedAt), day = new Date(d.getFullYear(), d.getMonth(), d.getDate()), last = all.at(-1);
    if (last && last.titleId === p.titleId && +last.day === +day) last.plays.push(p);
    else all.push({ key: `${p.id}`, titleId: p.titleId, title: p.title, day, plays: [p] });
  }
  const months = new Map<string, Sitting[]>();
  for (const s of all) { const m = s.day.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }); months.set(m, [...(months.get(m) ?? []), s]); }
  return [...months];
}

function Watched({ s }: { s: Sitting }) {
  const remove = useRemovePlays();
  const [newest] = s.plays, oldest = s.plays.at(-1)!, eps = s.plays.length;
  const what = newest!.season === null ? (eps > 1 ? `Watched ${eps} times` : newest!.year ?? '')
    : eps > 1 ? <><b>{code(oldest.season!, oldest.number!)}–{code(newest!.season!, newest!.number!)}</b> <span className="soft">{eps} episodes</span></>
    : <b>{code(newest!.season!, newest!.number!)}</b>;
  return <div className="card airs">
    <Link to={`/title/${s.titleId}`} title={[...new Set(s.plays.map((p) => (p.source === 'manual' ? 'Added by hand' : `From ${p.source[0]!.toUpperCase()}${p.source.slice(1)}`)))].join(', ')}>
      <Poster id={s.titleId} title={s.title} />
      <div className="when small num">{fmtDay(newest!.watchedAt)}</div>
      <div className="name">{s.title}</div>
      <div className="meta num small">{what}</div>
    </Link>
    <button type="button" className="quick" aria-label={`Remove ${s.title} from history${eps > 1 ? ` (${eps} plays)` : ''}`} title="Remove from history" disabled={remove.isPending} onClick={() => remove.mutate(s.plays.map((p) => p.id))}><X size={17} /></button>
  </div>;
}

/** What was watched, newest first, by month. An evening of one show's episodes is one poster. */
function History() {
  const q = useInfiniteQuery(pages('history', 200));
  return <Load q={q}>{(d) => d.pages[0]!.total ? <>
    {sittings(d.pages.flatMap((p) => p.items as Play[])).map(([month, all]) => <section key={month}><h2 className="month">{month}</h2><div className="grid">{all.map((s) => <Watched key={s.key} s={s} />)}</div></section>)}
    {q.hasNextPage && <div className="more"><button className="btn" onClick={() => void q.fetchNextPage()}>Show more</button></div>}</>
    : <Start text="Everything you watch is recorded here with its date." />}</Load>;
}
