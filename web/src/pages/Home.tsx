import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, code, num, post, type Episode, type Title, type User } from '../api.ts';
import { Card, Empty, Head, Load, Poster, Progress, say, Seg, useAct, usePageName } from '../ui.tsx';

interface Under { title: Title; episode: Episode; season: { aired: number; watched: number }; backdrop: string | null }
type Choice = 'movie' | 'show' | 'short' | 'server';
type Pick = Title & { reason: string | null };
interface HomeData { next: Under[]; waiting: number; rows: { key: string; title: string; picks: Pick[] }[]; choices: Choice[]; choosing: boolean; catalogReady: boolean; started: boolean }
const CHOICES: [Choice, string][] = [['movie', 'Movies'], ['show', 'Shows'], ['short', 'Under 100 min'], ['server', 'On my server']];

function CatalogNotice({ user }: { user: User }) {
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api('jobs'), enabled: user.role === 'admin', refetchInterval: 2000 });
  const j = jobs.data?.schedules.find((s: any) => s.type === 'catalog.refresh')?.last;
  const retry = useAct(() => post('jobs/catalog.refresh/run'));
  if (j?.status === 'failed') return <div className="notice err"><span className="grow">The catalogue could not be built. {j.error}</span><button className="btn" onClick={() => retry.mutate()}>Try again</button></div>;
  return <div className="notice" role="status"><div className="grow stack" style={{ gap: 8 }}><div><b>Building your catalogue.</b> <span className="soft">The first time, about 240 MB is downloaded and then sorted, which takes a few minutes. You can import your history meanwhile.</span></div><div className="bar"><i style={{ width: `${(j?.progress ?? 0) * 100}%` }} /></div><span className="small soft">{j?.message ?? 'Starting'}</span></div></div>;
}

function Next({ x }: { x: Under }) {
  const e = x.episode;
  // By the time of an Undo, this card shows the next episode, so the one that was ticked is passed along.
  const act = useAct((ep: Episode) => post('episodes/watch', { ids: [ep.id] }), (_, ep) => say(`${x.title.title} ${code(ep.season, ep.number)} watched`, () => undo.mutate(ep.id)));
  const undo = useAct((id: number) => post('episodes/unwatch', { ids: [id] }));
  const [noArt, setNoArt] = useState(false);
  return <div className="up">
    <Link to={`/title/${x.title.id}`}>
      {x.backdrop && !noArt ? <img src={`/api/v1/backdrop/${x.backdrop}`} alt="" onError={() => setNoArt(true)} /> : <Poster id={x.title.id} title={x.title.title} />}
      <div className="up-text"><h3>{x.title.title}</h3><div className="ep"><b className="num">{code(e.season, e.number)}</b> {e.name}</div></div>
    </Link>
    <button className="up-tick" aria-label={`Mark ${x.title.title} ${code(e.season, e.number)} watched`} disabled={act.isPending} onClick={() => act.mutate(e)}><Check size={21} strokeWidth={2.6} /></button>
    <Progress {...x.season} />
  </div>;
}

// Told to the server a few at a time. Once per visit is enough, as it counts days.
const told = new Set<number>(), untold = new Set<number>();
function tell() {
  const ids = [...untold];
  untold.clear();
  if (ids.length) void post('suggestions/shown', { ids }).catch(() => ids.forEach((id) => told.delete(id)));
}
/** Notes which posters somebody really had on screen, so that those nobody takes up can rest. */
function useShown(of: unknown) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const timers = new Map<Element, number>();
    const watch = new IntersectionObserver((xs) => {
      for (const x of xs) {
        clearTimeout(timers.get(x.target));
        const id = Number((x.target as HTMLElement).dataset.id);
        if (x.isIntersecting && !told.has(id)) timers.set(x.target, window.setTimeout(() => { told.add(id); untold.add(id); }, 1000));
      }
    }, { threshold: 0.6 });
    for (const li of ref.current.children) watch.observe(li);
    const every = setInterval(tell, 4000);
    return () => { watch.disconnect(); timers.forEach((t) => clearTimeout(t)); clearInterval(every); tell(); };
  }, [of]);
  return ref;
}
function Picks({ picks, label, row }: { picks: Pick[]; label: string; row?: boolean }) {
  const ref = useShown(picks.map((t) => t.id).join());
  return <ul ref={ref} className={row ? 'picks across' : 'grid picks'} tabIndex={row ? 0 : undefined} aria-label={label}>{picks.map((t) => <li key={t.id} data-id={t.id}><Card t={t} offer={t} /></li>)}</ul>;
}
function Suggested({ d }: { d: HomeData }) {
  // In the address, so that coming back from a title finds the same choice.
  const [params, setParams] = useSearchParams();
  const choice = d.choices.find((c) => c === params.get('show'));
  const chosen = useQuery({ queryKey: ['home', 'choice', choice], queryFn: () => api<Pick[]>(`suggestions?choice=${choice}`), enabled: !!choice });
  const rows = d.rows.map((r) => <div key={r.key} className="why-row"><h3>{r.title}</h3><Picks row picks={r.picks} label={r.title} /></div>);
  if (!d.choices.length) return d.rows.map((r) => <section key={r.key}><Head level={2} title={r.title} /><Picks picks={r.picks} label={r.title} /></section>);
  return <section><Head level={2} title="Suggested for you"><Seg label="Show" value={choice ?? 'all'} options={[['all', 'All'], ...CHOICES.filter(([c]) => d.choices.includes(c))]} onChange={(c) => setParams(c === 'all' ? {} : { show: c }, { replace: true })} /></Head>
    {choice ? <Load q={chosen}>{(picks) => <Picks picks={picks} label={CHOICES.find(([c]) => c === choice)![1]} />}</Load> : rows}</section>;
}

export function Home({ user }: { user: User }) {
  const q = useQuery({ queryKey: ['home'], queryFn: () => api<HomeData>('home'), refetchInterval: (x) => (x.state.data?.catalogReady && !x.state.data.choosing ? false : 4000) });
  usePageName('Home');
  return <div className="home">
    <h1 className="unseen">Home</h1>
    <Load q={q}>{(d) => <>
        {!d.catalogReady && <CatalogNotice user={user} />}
        {d.next.length > 0 && <section><Head level={2} title="Up next">{d.waiting > d.next.length && <Link className="btn quiet" to="/library/shows">All {num(d.waiting)} shows</Link>}</Head><div className="next">{d.next.map((x) => <Next key={x.title.id} x={x} />)}</div></section>}
        {!d.started && <section><Empty title="Bring your history with you" text="Import what you have tracked on IMDb, Trakt, TV Time, Letterboxd or Simkl, connect Plex or Jellyfin, or press Track to start by hand."><Link className="btn main" to="/import">Import history</Link>{user.role === 'admin' && <Link className="btn" to="/settings/media">Connect Plex or Jellyfin</Link>}</Empty></section>}
        {d.started && !d.next.length && !d.rows.length && <section><Empty title="You are all caught up" text="New episodes of your shows appear here. Press Track when you have watched something."><Link className="btn" to="/discover">Find something</Link></Empty></section>}
        {d.rows.length > 0 && <Suggested d={d} />}
      </>}</Load>
  </div>;
}
