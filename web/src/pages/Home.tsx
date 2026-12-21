import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, code, del, num, post, type Episode, type Title, type User } from '../api.ts';
import { Tracker } from '../Track.tsx';
import { Card, Empty, Head, Load, Poster, say, Strip, useAct } from '../ui.tsx';

interface Under { title: Title; episode: Episode; strip: string[]; aired: number; watched: number }
export type Pick = Title & { from: 'left' | 'show' | 'movie' | 'seen'; reason: string | null };
interface HomeData { next: Under[]; waiting: number; picks: Pick[]; choosing: boolean; catalogReady: boolean; started: boolean }

function CatalogNotice({ user }: { user: User }) {
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api('jobs'), enabled: user.role === 'admin', refetchInterval: 2000 });
  const j = jobs.data?.schedules.find((s: any) => s.type === 'catalog.refresh')?.last;
  const retry = useAct(() => post('jobs/catalog.refresh/run'));
  if (j?.status === 'failed') return <div className="notice err"><span className="grow">The catalogue could not be built. {j.error}</span><button className="btn" onClick={() => retry.mutate()}>Try again</button></div>;
  return <div className="notice" role="status"><div className="grow stack" style={{ gap: 8 }}><div><b>Building your catalogue.</b> <span className="soft">About 300 MB is downloaded the first time, which takes a few minutes. You can import your history meanwhile.</span></div><div className="bar"><i style={{ width: `${(j?.progress ?? 0) * 100}%` }} /></div><span className="small soft">{j?.message ?? 'Starting'}</span></div></div>;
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

const GAP = { x: 16, y: 20 };
/**
 * As many posters as fit between Up next and the bottom of the window, so Home needs no scrolling. Posters stay between about
 * 96 and 190 pixels wide; two rows are preferred over larger posters. Phones scroll anyway, so they get a fixed number.
 */
function useFit(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ cols: number; rows: number } | null>(null);
  const [text, setText] = useState(46); // the name and year under a poster
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el || matchMedia('(max-width: 900px)').matches) { setFit(null); return; }
    const width = el.clientWidth, room = innerHeight - el.getBoundingClientRect().top - 20;
    const at = (cols: number) => { const w = (width - GAP.x * (cols - 1)) / cols; return { cols, w, rows: Math.max(1, Math.floor((room + GAP.y) / (w * 1.5 + text + GAP.y))) }; };
    let best = at(Math.max(3, Math.round(width / 170)));
    while (best.rows < 2 && at(best.cols + 1).w >= 96) best = at(best.cols + 1);
    setFit({ cols: best.cols, rows: Math.min(best.rows, 3) });
  }, [text]);
  useLayoutEffect(() => { measure(); addEventListener('resize', measure); return () => removeEventListener('resize', measure); }, [measure, count]);
  // The estimate of the text is checked against a real card once one is drawn.
  useLayoutEffect(() => {
    const card = ref.current?.querySelector<HTMLElement>('.card'), poster = card?.querySelector<HTMLElement>('.poster');
    if (card && poster && Math.abs(card.offsetHeight - poster.offsetHeight - text) > 2) setText(card.offsetHeight - poster.offsetHeight);
  });
  return { ref, fit, shown: fit ? fit.cols * fit.rows : 12 };
}

export function Home({ user }: { user: User }) {
  const q = useQuery({ queryKey: ['home'], queryFn: () => api<HomeData>('home'), refetchInterval: (x) => (x.state.data?.catalogReady && !x.state.data.choosing ? false : 4000) });
  const grid = useFit(q.data?.picks.length ?? 0), narrow = matchMedia('(max-width: 600px)').matches;
  return <div className="home">
    <section><Tracker placeholder={narrow ? 'What did you watch?' : 'What did you watch? Search a movie or show to track'} /></section>
    <Load q={q}>{(d) => {
      const mine = d.picks.some((p) => p.from !== 'seen');
      return <>
        {!d.catalogReady && <CatalogNotice user={user} />}
        {d.next.length > 0 && <section><Head level={2} title="Up next">{d.waiting > d.next.length && <Link className="btn quiet" to="/library/shows">All {num(d.waiting)} shows</Link>}</Head><div className="next three">{d.next.map((x) => <Next key={x.title.id} x={x} />)}</div></section>}
        {!d.started && <section><Empty title="Bring your history with you" text="Import what you have tracked on IMDb, Trakt, TV Time, Letterboxd or Simkl, connect Plex, or search above to start by hand."><Link className="btn main" to="/import">Import history</Link>{user.role === 'admin' && <Link className="btn" to="/settings/plex">Connect Plex</Link>}</Empty></section>}
        {d.picks.length > 0 && <section><Head level={2} title={mine ? 'Suggested for you' : 'Seen any of these?'} /><div ref={grid.ref} className="grid picks" style={grid.fit ? { gridTemplateColumns: `repeat(${grid.fit.cols}, minmax(0, 1fr))` } : undefined}>{d.picks.slice(0, grid.shown).map((t) => <Card key={t.id} t={t} offer={t} />)}</div></section>}
      </>;
    }}</Load>
  </div>;
}
export const removePlay = (id: number) => del(`plays/${id}`);
