import { useQuery } from '@tanstack/react-query';
import { Ban, Bookmark, CalendarDays, Check, Clapperboard, ListPlus, Play, RefreshCw, Send, Tv } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, client, code, countryName, fmtDate, languageName, num, post, put, del, type Episode } from '../api.ts';
import { Bone, Bones, Confirm, Dialog, Empty, Field, Load, Poster, say, Seg, Stars, Strip, useAct, useLists, usePageName, useRemovePlays, useTrack } from '../ui.tsx';

export function TitlePage() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['title', id], queryFn: () => api(`titles/${id}`), refetchInterval: (x) => ((x.state.data as any)?.refreshing ? 600 : false) });
  return <Load q={q} wait={<TitleBones />}>{(t) => <Detail key={t.id} t={t} />}</Load>;
}
const seasonsOf = (eps: Episode[]) => [...Map.groupBy(eps, (e) => e.season)].sort(([a], [b]) => (a || 999) - (b || 999));
const mark = (e: Episode) => (e.watchedAt ? 'w' : e.aired ? 'a' : 'u');

function Detail({ t }: { t: any }) {
  usePageName(t.year ? `${t.title} (${t.year})` : t.title);
  const [dialog, setDialog] = useState<'list' | 'when' | 'clear' | null>(null);
  const state = useAct((p: object) => put(`titles/${t.id}/state`, p));
  const reload = useAct(() => post(`titles/${t.id}/refresh`), (r) => say(`Updated from ${r.source}`));
  const features = useQuery({ queryKey: ['features'], queryFn: () => api('features') });
  const send = useAct((i: any) => post(`titles/${t.id}/send`, { instanceId: i.id }), (_r, i) => say(`Added to ${i.name}`));
  const clear = useAct(() => del(`titles/${t.id}/plays`), 'History cleared');
  const { data: x, isPending: waiting } = useQuery({ queryKey: ['details', t.id], queryFn: () => api(`titles/${t.id}/details`), staleTime: (q) => (q.state.data?.problem ? 0 : 6e5), refetchInterval: (q) => (q.state.data?.problem && q.state.dataUpdateCount < 5 ? 2e4 : false) });
  // On a first visit the summary and links can arrive just after the title itself.
  const thin = !t.overview || !t.tmdbId;
  useEffect(() => { if (x && thin) void client.invalidateQueries({ queryKey: ['title'] }); }, [!!x]);
  const track = useTrack({ id: t.id, title: t.title, watchlist: t.state.watchlist });
  const s = t.state, eps: Episode[] = t.episodes;
  const targets = (features.data?.instances ?? []).filter((i: any) => (i.type === 'radarr') === (t.kind === 'movie') && !t.library.some((l: any) => l.id === i.id));
  // The same test as the Status filter: an end year from IMDb, or the episode source saying so.
  const run = t.kind !== 'show' ? null : t.endYear || t.status === 'ended' ? 'Ended' : t.status === 'upcoming' ? 'Upcoming' : t.status === 'continuing' ? 'Continuing' : null;
  const years = t.kind === 'show' && t.year ? (t.endYear === t.year || (t.status === 'ended' && !t.endYear) ? t.year : `${t.year}–${t.endYear ?? 'now'}`) : t.year;
  return <div className="detail">
    <Poster id={t.id} title={t.title} year={t.year} />
    <div>
      <h1>{t.title}</h1>{t.originalTitle && <p className="soft">{t.originalTitle}</p>}
      <div className="facts num">{run && <span className={`airing ${run.toLowerCase()}`}>{run}</span>}<span>{years}</span>{t.runtime && <span>{t.runtime} min</span>}{t.genres.length > 0 && <span>{t.genres.join(', ')}</span>}{t.languages.length > 0 && <span>{t.languages.map(languageName).join(', ')}</span>}{t.countries.length > 0 && <span>{t.countries.map(countryName).join(', ')}</span>}</div>
      <Ratings t={t} x={x} waiting={waiting} />
      <div className="row">
        {t.kind === 'movie' && !s.plays && <button className="btn main" disabled={track.isPending} onClick={() => track.mutate()}><Check size={17} />Mark watched</button>}
        {t.kind === 'movie' && <button className="btn" onClick={() => setDialog('when')}>{s.plays ? <><Check size={17} />{`Watched ${s.plays > 1 ? `${s.plays} times` : fmtDate(s.lastWatched)}`}</> : <><CalendarDays size={17} />Another date</>}</button>}
        {t.next && <button className="btn main" disabled={track.isPending} onClick={() => track.mutate()}><Check size={17} />Mark {code(t.next.season, t.next.number)} watched</button>}
        {t.kind === 'show' && <button className={`btn ${s.followed ? 'on' : ''}`} aria-pressed={s.followed} onClick={() => state.mutate({ followed: !s.followed })}><Tv size={17} />{s.followed ? 'Following' : 'Follow'}</button>}
        <button className={`btn ${s.watchlist ? 'on' : ''}`} aria-pressed={s.watchlist} onClick={() => state.mutate({ watchlist: !s.watchlist })}><Bookmark size={17} fill={s.watchlist ? 'currentColor' : 'none'} />Watchlist</button>
        <button className="btn" onClick={() => setDialog('list')}><ListPlus size={17} />Add to list</button>
        {t.kind === 'show' && <button className={`btn quiet ${s.dropped ? 'on' : ''}`} aria-pressed={s.dropped} onClick={() => state.mutate({ dropped: !s.dropped })}><Ban size={17} />{s.dropped ? 'Dropped' : 'Drop'}</button>}
        {t.plex && <a className="btn" href={t.plex} target="_blank" rel="noreferrer"><Play size={16} />Open in Plex</a>}
        {x?.trailer && <a className="btn" href={`https://www.youtube.com/watch?v=${x.trailer}`} target="_blank" rel="noreferrer"><Clapperboard size={16} />Trailer</a>}
        {targets.map((i: any) => <button key={i.id} className="btn" disabled={send.isPending} onClick={() => send.mutate(i)}><Send size={16} />Send to {i.name}</button>)}
      </div>
    </div>
    <div className="below" style={{ gridColumn: 2 }}>
      <div className="row"><Stars value={s.rating} onRate={(rating) => state.mutate({ rating })} /><span className="soft num">{s.rating ? `You rated it ${s.rating}/10` : 'Rate it'}</span></div>
      {x?.tagline && <p className="tagline">{x.tagline}</p>}
      {t.overview ? <p className="overview">{t.overview}</p> : waiting || t.refreshing ? <Bones label="Loading the summary"><SummaryBones /></Bones> : t.kind === 'movie' && <p className="overview soft">No summary. Connecting Radarr, or adding a TMDB key, fills in posters and summaries for movies.</p>}
      <div className="places small">{(t.library.length > 0 || t.lists.length > 0) && <div>{t.library.map((l: any) => <span key={l.id} style={{ color: 'var(--lib)' }}>In {l.name}{l.hasFile ? '' : ', not downloaded yet'}</span>)}{t.lists.length > 0 && <span className="soft">In your lists</span>}{t.lists.map((l: any) => <Link key={l.id} className="chip" to={`/lists/${l.id}`}>{l.name}</Link>)}</div>}</div>
      {x?.problem && <p className="small soft" role="status">The cast and TMDB score could not be loaded. {x.problem}</p>}
      {waiting && <Bones label="Loading the cast and details"><AboutBones /></Bones>}
      {x && <About x={x} show={t.kind === 'show'} />}
      {t.kind === 'show' && <section style={{ marginTop: 26 }}>
        <div className="head"><h2>Episodes</h2><div className="row">{t.metaSource && <span className="small soft">From {t.metaSource}</span>}<button className="btn quiet" disabled={reload.isPending || t.refreshing} onClick={() => reload.mutate()}><RefreshCw size={16} />Update</button>{s.plays > 0 && <button className="btn quiet danger" onClick={() => setDialog('clear')}>Clear history</button>}</div></div>
        {eps.length ? <Seasons eps={eps} /> : t.refreshing || reload.isPending ? <Bones label="Loading the episodes" className="lines">{Array.from({ length: 4 }, (_, i) => <Bone key={i} h={50} r={10} />)}</Bones>
          : t.problem ? <Empty title="The episodes could not be loaded" text={`${t.problem}. Update to try again.`} />
          : <Empty title="No episodes found" text="None of the episode sources know this show yet. Update to look again." />}
      </section>}
      {t.plays.length > 0 && <section><h2 style={{ marginBottom: 10 }}>Viewings</h2><Plays plays={t.plays} /></section>}
    </div>
    {dialog === 'when' && <WhenDialog t={t} onClose={() => setDialog(null)} />}
    {dialog === 'list' && <AddToList t={t} onClose={() => setDialog(null)} />}
    {dialog === 'clear' && <Confirm title="Clear your history for this show?" text={`This removes all ${s.plays} episode viewings of ${t.title}. It cannot be undone.`} action="Clear history" onYes={() => clear.mutate()} onClose={() => setDialog(null)} />}
  </div>;
}
/** The age rating where the reader lives, if there is one, or else the American one. */
function ageRating(c: Record<string, string>) {
  const at = [new Intl.Locale(navigator.language).region, 'US', 'GB'].find((r) => r && c[r]);
  return at && `${c[at]} (${countryName(at)})`;
}
const SummaryBones = () => <div className="lines" style={{ maxWidth: '68ch', margin: '22px 0' }}><Bone /><Bone w="96%" /><Bone w="62%" /></div>;
const AboutBones = () => <>
  <div className="about">{[110, 150, 90, 120, 140].map((w, i) => <div key={i} className="lines"><Bone w={64} h={11} /><Bone w={w} /></div>)}</div>
  <Bone w={56} h={20} />
  <ul className="cast" style={{ overflow: 'hidden' }}>{Array.from({ length: 10 }, (_, i) => <li key={i}><Bone w={96} h={128} r={8} /><Bone w={80} h={11} /><Bone w={56} h={11} /></li>)}</ul>
</>;
/** The first visit to a title can take a few seconds, while its details are fetched. */
const TitleBones = () => <Bones label="Loading" className="detail">
  <span className="poster" />
  <div className="lines"><Bone w="min(100%, 380px)" h={46} r={8} /><Bone w="min(80%, 300px)" /><Bone w="min(90%, 330px)" h={24} /><Bone w="min(100%, 460px)" h={38} r={8} /></div>
  <div className="below" style={{ gridColumn: 2 }}><SummaryBones /><AboutBones /></div>
</Bones>;
/** Each score is also the way to its site. A site without a score still gets its logo, when the title's own page there is known. */
function Ratings({ t, x, waiting }: { t: any; x: any; waiting: boolean }) {
  const s = x?.scores ?? {}, find = encodeURIComponent(t.title);
  const rows = ([
    ['IMDb', '/imdb.svg', t.rating?.toFixed(1), `${num(t.votes)} votes`, t.imdbId && `https://www.imdb.com/title/${t.imdbId}/`],
    // Nobody gives the address of a title on these two, so they open a search for it.
    ['Rotten Tomatoes', '/rottentomatoes.svg', s.tomatoes && `${s.tomatoes}%`, 'critics', s.tomatoes && `https://www.rottentomatoes.com/search?search=${find}`],
    ['Metacritic', '/metacritic.svg', s.metacritic, 'critics', s.metacritic && `https://www.metacritic.com/search/${find}/`],
    ['TMDB', '/tmdb.svg', x?.tmdbRating && `${Math.round(x.tmdbRating * 10)}%`, `${num(x?.tmdbVotes ?? 0)} votes`, !waiting && t.tmdbId && `https://www.themoviedb.org/${t.kind === 'movie' ? 'movie' : 'tv'}/${t.tmdbId}`],
  ] as [string, string, string | number | null, string, string | false | null][]).filter(([, , v, , url]) => v || url);
  return (rows.length > 0 || waiting) && <ul className="ratings num" aria-label="Ratings">{rows.map(([name, logo, v, from, url]) => {
    const inside = <><b><img src={logo} alt={name} />{v}</b>{v && <small className="small soft">{from}</small>}</>;
    return <li key={name}>{url ? <a href={url} target="_blank" rel="noreferrer" title={`Open on ${name}`}>{inside}</a> : <span>{inside}</span>}</li>;
  })}{waiting && [84, 70, 96].map((w) => <li key={w} className="bones" aria-hidden><Bone w={w} h={24} /></li>)}</ul>;
}
function About({ x, show }: { x: any; show: boolean }) {
  const facts = ([
    [x.directors?.length > 1 ? 'Directors' : 'Director', x.directors?.join(', ')], ['Created by', x.creators?.join(', ')], [x.writers?.length > 1 ? 'Writers' : 'Writer', x.writers?.join(', ')],
    [show ? 'First aired' : 'Released', x.released && fmtDate(x.released)], ['Age rating', x.certificates && ageRating(x.certificates)], [show ? 'Network' : 'Studio', x.companies?.join(', ')],
  ] as [string, string | undefined][]).filter(([, v]) => v);
  return <>
    {facts.length > 0 && <dl className="about">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
    {x.cast?.length > 0 && <section><h2>Cast</h2><ul className="cast" tabIndex={0} aria-label="Cast">{x.cast.map((p: any, i: number) => <li key={i}><Photo {...p} /><b>{p.name}</b>{p.role && <span className="soft">{p.role}</span>}</li>)}</ul></section>}
  </>;
}
function Photo({ name, photo }: { name: string; photo: string | null }) {
  const [bad, setBad] = useState(false);
  return <div className="photo">{photo && !bad ? <img src={`/api/v1/cast/${photo}`} alt="" loading="lazy" onError={() => setBad(true)} /> : <span aria-hidden>{name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('')}</span>}</div>;
}
function Plays({ plays }: { plays: any[] }) {
  const remove = useRemovePlays();
  return <div className="rows">{plays.map((p) => <div key={p.id}><span className="grow num">{fmtDate(p.watchedAt)}</span><span className="small soft">{p.source}</span><button className="btn quiet" onClick={() => remove.mutate([p.id])}>Remove</button></div>)}</div>;
}
function Seasons({ eps }: { eps: Episode[] }) {
  const watch = useAct((ids: number[]) => post('episodes/watch', { ids }), (r, ids) => {
    // Ticking an episode in the middle often means the ones before it were seen too.
    const e = ids.length === 1 ? eps.find((x) => x.id === ids[0]) : undefined;
    const before = e && e.season > 0 ? eps.filter((x) => x.season > 0 && x.aired && !x.watchedAt && (x.season < e.season || (x.season === e.season && x.number < e.number))).map((x) => x.id) : [];
    say(`${r.changed} episode${r.changed === 1 ? '' : 's'} watched`, () => undo.mutate(ids), before.length ? { label: `Also mark the ${before.length} before it`, run: () => watch.mutate(before) } : undefined);
  });
  const undo = useAct((ids: number[]) => post('episodes/unwatch', { ids }));
  const seasons = seasonsOf(eps);
  const current = seasons.find(([n, es]) => n > 0 && es.some((e) => e.aired && !e.watchedAt))?.[0];
  const all = eps.filter((e) => e.season > 0);
  const busy = watch.isPending || undo.isPending;
  return <>
    <div style={{ marginBottom: 18 }}><Strip seasons={seasons.filter(([n]) => n > 0).map(([, es]) => es.map(mark).join(''))} /><p className="small soft num" style={{ marginTop: 8 }}>{all.filter((e) => e.watchedAt).length} watched of {all.filter((e) => e.aired).length} aired</p></div>
    {seasons.map(([n, es]) => {
      const todo = es.filter((e) => e.aired && !e.watchedAt).map((e) => e.id);
      return <details key={n} className="season" open={n === current}><summary><h3 className="num" style={{ width: 84 }}>{n ? `Season ${n}` : 'Specials'}</h3><Strip seasons={[es.map(mark).join('')]} /><span className="small soft num" style={{ marginLeft: 'auto' }}>{es.filter((e) => e.watchedAt).length}/{es.length}</span></summary>
        <ol>{todo.length > 0 && <li style={{ display: 'block' }}><button className="btn quiet" disabled={busy} onClick={() => watch.mutate(todo)}><Check size={16} />Mark {todo.length === es.length ? 'the season' : `the ${todo.length} left`} as watched</button></li>}
          {es.map((e) => <li key={e.id}><button className={`tick ${e.watchedAt ? 'on' : ''}`} disabled={busy || (!e.aired && !e.watchedAt)} aria-pressed={!!e.watchedAt} aria-label={`${code(e.season, e.number)} watched`} onClick={() => (e.watchedAt ? undo : watch).mutate([e.id])}><Check size={16} strokeWidth={3.5} /></button><span className="soft num">{e.number}</span><span title={e.overview ?? undefined}>{e.name ?? `Episode ${e.number}`}</span><span className="small soft num when">{e.watchedAt ? `Watched ${fmtDate(e.watchedAt)}` : e.airDate ? `${e.aired ? '' : 'Airs '}${fmtDate(e.airDate)}` : e.aired ? '' : 'No date yet'}</span></li>)}</ol></details>;
    })}
  </>;
}
function WhenDialog({ t, onClose }: { t: any; onClose: () => void }) {
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const [at, setAt] = useState(() => local(new Date()));
  const act = useAct(() => post(`titles/${t.id}/plays`, { watchedAt: new Date(at).toISOString() }), () => { say(`${t.title} watched`); onClose(); });
  return <Dialog title={t.state.plays ? 'Add another viewing' : 'When did you watch it?'} onClose={onClose}><form className="stack" onSubmit={(e) => { e.preventDefault(); act.mutate(); }}><Field label="Date and time"><input type="datetime-local" required max={local(new Date(Date.now() + 6e4))} value={at} onChange={(e) => setAt(e.target.value)} /></Field><div><button className="btn main" disabled={act.isPending}>Save viewing</button></div></form></Dialog>;
}
function AddToList({ t, onClose }: { t: any; onClose: () => void }) {
  const lists = useLists();
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'pick' | 'new'>('pick');
  const add = useAct((l: any) => post(`lists/${l.id}/items`, { titleId: t.id }), (r, l) => { say(r.added ? `Added to ${l.name}` : `Already in ${l.name}`); onClose(); });
  const create = useAct(async () => { const l = await post('lists', { name, mode: 'static', kind: t.kind }); await post(`lists/${l.id}/items`, { titleId: t.id }); }, () => { say(`Added to ${name}`); onClose(); });
  return <Dialog title="Add to list" onClose={onClose}><Load q={lists}>{(all) => {
    const mine = all.filter((l) => l.mine && l.mode === 'static' && l.kind === t.kind);
    return <><Seg label="List" value={mine.length ? mode : 'new'} onChange={setMode} options={mine.length ? [['pick', 'Your lists'], ['new', 'New list']] : [['new', 'New list']]} />
      {mine.length && mode === 'pick' ? <div className="rows">{mine.map((l) => <div key={l.id}><span className="grow">{l.name} <span className="soft small">{l.items}</span></span><button className="btn" onClick={() => add.mutate(l)}>Add</button></div>)}</div>
        : <form className="stack" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}><Field label="Name"><input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field><div><button className="btn main" disabled={create.isPending}>Create and add</button></div></form>}</>;
  }}</Load></Dialog>;
}
