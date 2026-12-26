import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { Link } from 'react-router';
import { api, code, num, post, type Episode, type Title, type User } from '../api.ts';
import { Card, Empty, Head, Load, Poster, say, Strip, useAct, usePageName } from '../ui.tsx';

interface Under { title: Title; episode: Episode; strip: string[]; aired: number; watched: number }
export type Pick = Title & { from: 'show' | 'movie' | 'seen'; reason: string | null };
interface HomeData { next: Under[]; waiting: number; picks: Pick[]; choosing: boolean; catalogReady: boolean; started: boolean }

function CatalogNotice({ user }: { user: User }) {
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api('jobs'), enabled: user.role === 'admin', refetchInterval: 2000 });
  const j = jobs.data?.schedules.find((s: any) => s.type === 'catalog.refresh')?.last;
  const retry = useAct(() => post('jobs/catalog.refresh/run'));
  if (j?.status === 'failed') return <div className="notice err"><span className="grow">The catalogue could not be built. {j.error}</span><button className="btn" onClick={() => retry.mutate()}>Try again</button></div>;
  return <div className="notice" role="status"><div className="grow stack" style={{ gap: 8 }}><div><b>Building your catalogue.</b> <span className="soft">The first time, about 240 MB is downloaded and then sorted, which takes a few minutes. You can import your history meanwhile.</span></div><div className="bar"><i style={{ width: `${(j?.progress ?? 0) * 100}%` }} /></div><span className="small soft">{j?.message ?? 'Starting'}</span></div></div>;
}

function Next({ x }: { x: Under }) {
  const e = x.episode;
  const act = useAct(() => post('episodes/watch', { ids: [e.id] }), () => say(`${x.title.title} ${code(e.season, e.number)} watched`, () => undo.mutate()));
  const undo = useAct(() => post('episodes/unwatch', { ids: [e.id] }));
  return <div className="up">
    <Link to={`/title/${x.title.id}`} tabIndex={-1} aria-hidden><Poster id={x.title.id} title={x.title.title} tiny /></Link>
    <div style={{ minWidth: 0 }}><h3><Link to={`/title/${x.title.id}`}>{x.title.title}</Link></h3><div className="ep small"><b className="num">{code(e.season, e.number)}</b> <span className="soft">{e.name}</span></div><Strip seasons={x.strip} /><div className="small soft num" style={{ marginTop: 5 }}>{x.aired - x.watched} left</div></div>
    <button className="btn icon" aria-label={`Mark ${x.title.title} ${code(e.season, e.number)} watched`} disabled={act.isPending} onClick={() => act.mutate()}><Check size={19} /></button>
  </div>;
}

export function Home({ user }: { user: User }) {
  const q = useQuery({ queryKey: ['home'], queryFn: () => api<HomeData>('home'), refetchInterval: (x) => (x.state.data?.catalogReady && !x.state.data.choosing ? false : 4000) });
  usePageName('Home');
  return <div className="home">
    <h1 className="unseen">Home</h1>
    <Load q={q}>{(d) => {
      const mine = d.picks.some((p) => p.from !== 'seen');
      return <>
        {!d.catalogReady && <CatalogNotice user={user} />}
        {d.next.length > 0 && <section><Head level={2} title="Up next">{d.waiting > d.next.length && <Link className="btn quiet" to="/library/shows">All {num(d.waiting)} shows</Link>}</Head><div className="next three">{d.next.map((x) => <Next key={x.title.id} x={x} />)}</div></section>}
        {!d.started && <section><Empty title="Bring your history with you" text="Import what you have tracked on IMDb, Trakt, TV Time, Letterboxd or Simkl, connect Plex or Jellyfin, or press Track to start by hand."><Link className="btn main" to="/import">Import history</Link>{user.role === 'admin' && <Link className="btn" to="/settings/media">Connect Plex or Jellyfin</Link>}</Empty></section>}
        {d.started && !d.next.length && !d.picks.length && <section><Empty title="You are all caught up" text="New episodes of your shows appear here. Press Track when you have watched something."><Link className="btn" to="/discover">Find something</Link></Empty></section>}
        {d.picks.length > 0 && <section><Head level={2} title={mine ? 'Suggested for you' : 'Seen any of these?'} /><div className="grid picks">{d.picks.map((t) => <Card key={t.id} t={t} offer={t} />)}</div></section>}
      </>;
    }}</Load>
  </div>;
}
