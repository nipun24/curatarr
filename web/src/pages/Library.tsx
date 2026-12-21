import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { Link, NavLink, useParams } from 'react-router';
import { api, code, fmtDate, num, type Title } from '../api.ts';
import { Empty, Grid, Head, Load, Seg, useAct, useKept } from '../ui.tsx';
import { removePlay } from './Home.tsx';

type Show = Title & { aired: number; watchedCount: number; state: 'watching' | 'caught-up' | 'finished' | 'dropped' };
const TABS = [['shows', 'Shows'], ['movies', 'Movies'], ['watchlist', 'Watchlist'], ['history', 'History']] as const;
const Start = ({ text }: { text: string }) => <Empty title="Nothing here yet" text={text}><Link className="btn main" to="/discover">Find something</Link><Link className="btn" to="/import">Import history</Link></Empty>;

export function LibraryPage() {
  const { tab = 'shows' } = useParams();
  return <><Head title="Library" /><div className="seg" style={{ marginBottom: 26 }}>{TABS.map(([t, l]) => <NavLink key={t} to={`/library/${t}`} className={() => (t === tab ? 'active' : '')}>{l}</NavLink>)}</div>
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
function History() {
  const q = useInfiniteQuery(pages('history', 100));
  const remove = useAct(removePlay, 'Removed from your history');
  return <Load q={q}>{(d) => d.pages[0]!.total ? <><div className="rows">{d.pages.flatMap((p) => p.items).map((r) => <div key={r.id}><span className="small soft num" style={{ width: 96, flex: 'none' }}>{fmtDate(r.watchedAt)}</span><div className="grow ep"><Link to={`/title/${r.titleId}`}><b>{r.title}</b></Link> <span className="soft">{r.season !== null ? `${code(r.season, r.number)} ${r.name ?? ''}` : r.year}</span></div><span className="small soft">{r.source}</span><button className="btn quiet icon" aria-label={`Remove ${r.title} from history`} onClick={() => remove.mutate(r.id)}><Trash2 size={16} /></button></div>)}</div>{q.hasNextPage && <div className="more"><button className="btn" onClick={() => void q.fetchNextPage()}>Show more</button></div>}</> : <Start text="Everything you watch is recorded here with its date." />}</Load>;
}
