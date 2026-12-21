import { useQuery } from '@tanstack/react-query';
import { Bookmark, Check, X } from 'lucide-react';
import { Link } from 'react-router';
import { api, code, del, fmtAgo, fmtDay, num, post, put, type Episode, type Title, type User } from '../api.ts';
import { Tracker } from '../Track.tsx';
import { Card, Empty, Head, Load, Poster, say, Strip, useAct, useReject } from '../ui.tsx';

type Up = Episode & { titleId: number; show: string };
interface Under { title: Title; episode: Episode; strip: string[]; aired: number; watched: number; last: string }
type Offer = Title & { reason: string };
interface HomeData { next: Under[]; left: Under[]; start: Offer[]; forYou: Offer[]; choosing: boolean; upcoming: Up[]; recent: any[]; waiting: number; movies: Title[]; stats: { movies: number; episodes: number; shows: number; minutes: number }; catalogReady: boolean }

export function CatalogNotice({ user }: { user: User }) {
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api('jobs'), enabled: user.role === 'admin', refetchInterval: 2000 });
  const j = jobs.data?.schedules.find((s: any) => s.type === 'catalog.refresh')?.last;
  const retry = useAct(() => post('jobs/catalog.refresh/run'));
  if (j?.status === 'failed') return <div className="notice err"><span className="grow">The catalogue could not be built. {j.error}</span><button className="btn" onClick={() => retry.mutate()}>Try again</button></div>;
  return <div className="notice" role="status"><div className="grow stack" style={{ gap: 8 }}><div><b>Building your catalogue.</b> <span className="soft">About 300 MB is downloaded the first time, which takes a few minutes. You can import your history meanwhile.</span></div><div className="bar"><i style={{ width: `${(j?.progress ?? 0) * 100}%` }} /></div><span className="small soft">{j?.message ?? 'Starting'}</span></div></div>;
}

function Next({ x, left }: { x: Under; left?: boolean }) {
  const e = x.episode;
  const act = useAct(() => post('episodes/watch', { ids: [e.id] }), () => say(`${x.title.title} ${code(e.season, e.number)} watched`, () => undo.mutate()));
  const undo = useAct(() => post('episodes/unwatch', { ids: [e.id] }));
  const back = useAct(() => put(`titles/${x.title.id}/state`, { dropped: false }));
  const drop = useAct(() => put(`titles/${x.title.id}/state`, { dropped: true }), () => say(`${x.title.title} dropped`, () => back.mutate()));
  return <div className="up">
    <Link to={`/title/${x.title.id}`} tabIndex={-1} aria-hidden><Poster id={x.title.id} title={x.title.title} tiny /></Link>
    <div style={{ minWidth: 0 }}><h3><Link to={`/title/${x.title.id}`}>{x.title.title}</Link></h3><div className="ep small"><b className="num">{code(e.season, e.number)}</b> <span className="soft">{e.name}</span></div><Strip seasons={x.strip} /><div className="small soft num" style={{ marginTop: 5 }}>{x.aired - x.watched} left{left && `, last watched ${fmtAgo(x.last)}`}</div></div>
    <div className="does">{left && <button className="btn quiet icon" title="Drop this show" aria-label={`Drop ${x.title.title}`} disabled={drop.isPending} onClick={() => drop.mutate()}><X size={18} /></button>}<button className="btn icon" aria-label={`Mark ${x.title.title} ${code(e.season, e.number)} watched`} disabled={act.isPending} onClick={() => act.mutate()}><Check size={19} /></button></div>
  </div>;
}
function Start({ t }: { t: Offer }) {
  const no = useReject(t);
  const save = useAct(() => put(`titles/${t.id}/state`, { watchlist: !t.watchlist }), t.watchlist ? 'Taken off your watchlist' : 'On your watchlist');
  return <div className="up">
    <Link to={`/title/${t.id}`} tabIndex={-1} aria-hidden><Poster id={t.id} title={t.title} tiny /></Link>
    <div style={{ minWidth: 0 }}><h3><Link to={`/title/${t.id}`}>{t.title}</Link></h3><div className="ep small soft num">{[t.year, t.rating?.toFixed(1), t.genres.slice(0, 2).join(', ')].filter(Boolean).join(' \u00b7 ')}</div><div className="because">{t.reason}</div></div>
    <div className="does"><button className="btn quiet icon" title="Not interested" aria-label={`Not interested in ${t.title}`} disabled={no.isPending} onClick={() => no.mutate()}><X size={18} /></button><button className="btn icon" title="Watchlist" aria-pressed={t.watchlist} aria-label={`${t.watchlist ? 'Remove from' : 'Add to'} watchlist: ${t.title}`} disabled={save.isPending} onClick={() => save.mutate()}><Bookmark size={18} fill={t.watchlist ? 'currentColor' : 'none'} /></button></div>
  </div>;
}
const Agenda = ({ items }: { items: Up[] }) => <div className="rows">{items.map((e) => <div key={e.id}><span className="soft small num" style={{ width: 92, flex: 'none' }}>{fmtDay(e.airDate!)}</span><div className="grow ep"><Link to={`/title/${e.titleId}`}><b>{e.show}</b></Link> <span className="soft">{e.name}</span></div><span className="num small soft">{code(e.season, e.number)}</span></div>)}</div>;

export function Home({ user }: { user: User }) {
  const q = useQuery({ queryKey: ['home'], queryFn: () => api<HomeData>('home'), refetchInterval: (x) => (x.state.data?.catalogReady && !x.state.data.choosing ? false : 4000) });
  return <>
    <section className="ask-first"><h1>What did you watch?</h1><Tracker /></section>
    <Load q={q}>{(d) => {
      const fresh = !d.recent.length && !d.next.length && !d.left.length;
      return <>
        {!d.catalogReady && <CatalogNotice user={user} />}
        {d.next.length > 0 && <section><Head level={2} title="Up next">{d.waiting > 4 && <Link className="btn quiet" to="/library/shows">All {num(d.waiting)} shows</Link>}</Head><div className="next">{d.next.map((x) => <Next key={x.title.id} x={x} />)}</div></section>}
        {d.left.length > 0 && <section><Head level={2} title="Pick up again" /><div className="next">{d.left.map((x) => <Next key={x.title.id} x={x} left />)}</div></section>}
        {d.start.length > 0 && <section><Head level={2} title="Start something new" /><div className="next">{d.start.map((t) => <Start key={t.id} t={t} />)}</div></section>}
        {d.forYou.length > 0 && <section><Head level={2} title="Movies for you" /><div className="shelf" tabIndex={0} role="region" aria-label="Movies suggested for you">{d.forYou.map((t) => <Card key={t.id} t={t} offer={t.reason} />)}</div></section>}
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
