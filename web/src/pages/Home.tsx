import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { Link } from 'react-router';
import { api, code, del, fmtAgo, fmtDay, num, post, type Episode, type Title, type User } from '../api.ts';
import { Tracker } from '../Track.tsx';
import { Card, Empty, Head, Load, Poster, say, Strip, useAct } from '../ui.tsx';

type Up = Episode & { titleId: number; show: string };
interface HomeData { next: { title: Title; episode: Episode; strip: string[]; aired: number; watched: number }[]; upcoming: Up[]; recent: any[]; waiting: number; movies: Title[]; stats: { movies: number; episodes: number; shows: number; minutes: number }; catalogReady: boolean }

export function CatalogNotice({ user }: { user: User }) {
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api('jobs'), enabled: user.role === 'admin', refetchInterval: 2000 });
  const j = jobs.data?.schedules.find((s: any) => s.type === 'catalog.refresh')?.last;
  const retry = useAct(() => post('jobs/catalog.refresh/run'));
  if (j?.status === 'failed') return <div className="notice err"><span className="grow">The catalogue could not be built. {j.error}</span><button className="btn" onClick={() => retry.mutate()}>Try again</button></div>;
  return <div className="notice" role="status"><div className="grow stack" style={{ gap: 8 }}><div><b>Building your catalogue.</b> <span className="soft">About 300 MB is downloaded the first time, which takes a few minutes. You can import your history meanwhile.</span></div><div className="bar"><i style={{ width: `${(j?.progress ?? 0) * 100}%` }} /></div><span className="small soft">{j?.message ?? 'Starting'}</span></div></div>;
}

function Next({ x }: { x: HomeData['next'][number] }) {
  const e = x.episode;
  const act = useAct(() => post('episodes/watch', { ids: [e.id] }), () => say(`${x.title.title} ${code(e.season, e.number)} watched`, () => undo.mutate()));
  const undo = useAct(() => post('episodes/unwatch', { ids: [e.id] }));
  return <div className="up">
    <Link to={`/title/${x.title.id}`} tabIndex={-1} aria-hidden><Poster id={x.title.id} title={x.title.title} tiny /></Link>
    <div style={{ minWidth: 0 }}><h3><Link to={`/title/${x.title.id}`}>{x.title.title}</Link></h3><div className="ep small"><b className="num">{code(e.season, e.number)}</b> <span className="soft">{e.name}</span></div><Strip seasons={x.strip} /><div className="small soft num" style={{ marginTop: 5 }}>{x.aired - x.watched} left</div></div>
    <button className="btn icon" aria-label={`Mark ${x.title.title} ${code(e.season, e.number)} watched`} disabled={act.isPending} onClick={() => act.mutate()}><Check size={19} /></button>
  </div>;
}
const Agenda = ({ items }: { items: Up[] }) => <div className="rows">{items.map((e) => <div key={e.id}><span className="soft small num" style={{ width: 92, flex: 'none' }}>{fmtDay(e.airDate!)}</span><div className="grow ep"><Link to={`/title/${e.titleId}`}><b>{e.show}</b></Link> <span className="soft">{e.name}</span></div><span className="num small soft">{code(e.season, e.number)}</span></div>)}</div>;

export function Home({ user }: { user: User }) {
  const q = useQuery({ queryKey: ['home'], queryFn: () => api<HomeData>('home'), refetchInterval: (x) => (x.state.data?.catalogReady ? false : 4000) });
  return <>
    <section className="ask-first"><h1>What did you watch?</h1><Tracker /></section>
    <Load q={q}>{(d) => {
      const fresh = !d.recent.length && !d.next.length;
      return <>
        {!d.catalogReady && <CatalogNotice user={user} />}
        {d.next.length > 0 && <section><Head level={2} title="Up next">{d.waiting > 4 && <Link className="btn quiet" to="/library/shows">All {num(d.waiting)} shows</Link>}</Head><div className="next">{d.next.map((x) => <Next key={x.title.id} x={x} />)}</div></section>}
        {d.movies.length > 0 && <section><Head level={2} title="Seen any of these?"><Link className="btn quiet" to="/discover">Discover more</Link></Head><div className="shelf" tabIndex={0} role="region" aria-label="Movies you may have seen">{d.movies.map((t) => <Card key={t.id} t={t} big />)}</div></section>}
        {fresh && <section><Empty title="Bring your history with you" text="Import what you have tracked on IMDb, Trakt, TV Time, Letterboxd or Simkl, connect Plex, or search above to start by hand."><Link className="btn main" to="/import">Import history</Link>{user.role === 'admin' && <Link className="btn" to="/settings/plex">Connect Plex</Link>}</Empty></section>}
        {(d.upcoming.length > 0 || d.recent.length > 0) && <section className="cols">
          {d.upcoming.length > 0 && <div><Head level={2} title="Airing soon"><Link className="btn quiet" to="/calendar">Calendar</Link></Head><Agenda items={d.upcoming} /></div>}
          {d.recent.length > 0 && <div><Head level={2} title="Last watched"><Link className="btn quiet" to="/library/history">History</Link></Head><div className="rows">{d.recent.map((r) => <div key={r.id}><div className="grow ep"><Link to={`/title/${r.titleId}`}><b>{r.title}</b></Link> <span className="soft">{r.name}</span></div>{r.season !== null && <span className="num small soft">{code(r.season, r.number)}</span>}<span className="small soft">{fmtAgo(r.watchedAt)}</span></div>)}</div></div>}
        </section>}
        {!fresh && <p className="soft small" style={{ marginTop: 30 }}>{num(d.stats.episodes)} episodes and {num(d.stats.movies)} movies watched, {num(Math.round(d.stats.minutes / 60))} hours in all. <Link to="/statistics">Statistics</Link></p>}
      </>;
    }}</Load>
  </>;
}
export function Calendar() {
  const q = useQuery({ queryKey: ['calendar'], queryFn: () => api<Up[]>('calendar?from=-7&days=60') });
  return <><Head title="Calendar" sub="Episodes of the shows you follow, from last week to two months ahead." /><Load q={q}>{(d) => d.length ? <Agenda items={d} /> : <Empty title="Nothing scheduled" text="Episodes appear here once you watch or follow a show that is still running." />}</Load></>;
}
export const removePlay = (id: number) => del(`plays/${id}`);
