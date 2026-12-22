import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, del, emptyRules, fmtAgo, num, post, put, type Kind, type List, type Rules, type Title, type User } from '../api.ts';
import { hasUnfinished } from '../Advanced.tsx';
import { Filters, forServer, merge, switchKind } from '../RuleEditor.tsx';
import { Why } from '../Why.tsx';
import { Check_, Confirm, Copy, Dialog, Empty, Field, Grid, Head, Load, Poster, say, sayError, Seg, useAct, useDebounced, useKept, useLists } from '../ui.tsx';

const MODES: Record<string, string> = { smart: 'Smart', static: 'Manual', remote: 'Linked' };
const what = (l: List) => `${num(l.items)} ${l.kind === 'movie' ? 'movies' : 'shows'}`;

export function Lists() {
  const q = useLists();
  return <><Head title="Lists" sub="Rules that find titles for you, picks of your own, and lists from elsewhere. Any of them can feed Sonarr or Radarr."><Link className="btn main" to="/lists/new"><Plus size={18} />New list</Link></Head>
    <Load q={q}>{(d) => d.length ? <div className="lists">{d.map((l) => <Link key={l.id} className="panel" to={`/lists/${l.id}`}><div className="fan">{l.preview!.map((t) => <Poster key={t.id} id={t.id} title={t.title} tiny />)}{Array.from({ length: 4 - l.preview!.length }, (_, i) => <span key={i} className="poster" />)}</div><div><h3>{l.name}</h3><p className="small soft">{MODES[l.mode]}, {what(l)}{!l.mine && `, by ${l.owner}`}{l.targets > 0 && ', sent automatically'}</p>{l.error && <p className="small bad">Last refresh failed</p>}</div></Link>)}</div>
      : <Empty title="Make your first list" text="Start from a ready-made set of rules, then adjust it and watch the results change."><Link className="btn main" to="/lists/new">New list</Link></Empty>}</Load></>;
}

const PRESETS: [string, Kind, Partial<Rules>][] = [
  ['Trending movies', 'movie', { sort: 'trend', votesMin: 1000, lastYears: 2 }],
  ['Great movies you missed', 'movie', { sort: 'weighted', ratingMin: 7.8, votesMin: 50000, hideWatched: true }],
  ['Hidden gems', 'movie', { sort: 'weighted', ratingMin: 7.3, votesMin: 2000, votesMax: 25000, hideWatched: true }],
  ['New shows worth starting', 'show', { sort: 'trend', lastYears: 1, ratingMin: 7, votesMin: 1000, hideWatched: true }],
  ['Finished shows to binge', 'show', { sort: 'weighted', ended: true, ratingMin: 8, votesMin: 20000, hideWatched: true }],
  ['Family night', 'movie', { sort: 'weighted', genresAny: ['Family'], runtimeMax: 115, votesMin: 10000, ratingMin: 6.8 }],
];

export function EditList() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['list-edit', id], queryFn: () => api<List>(`lists/${id}`), enabled: !!id, staleTime: 0, gcTime: 0 });
  return id ? <Load q={q}>{(l) => <Editor key={l.id} list={l} />}</Load> : <Editor />;
}
function Editor({ list }: { list?: List }) {
  const nav = useNavigate();
  const given = useLocation().state?.rules as Rules | undefined;
  const [f, setF] = useState(() => ({ name: list?.name ?? '', description: list?.description ?? '', shared: list?.shared ?? false, mode: list?.mode ?? 'smart', kind: list?.kind ?? given?.kind ?? ('movie' as Kind), url: list?.url ?? '' }));
  const [rules, setRules] = useState<Rules>(() => list?.rules ? { ...emptyRules(list.kind), ...list.rules } : { ...(given ?? { ...emptyRules('movie'), votesMin: 1000 }), limit: 100 });
  const save = useAct(() => {
    const body = { ...f, rules: f.mode === 'smart' ? forServer({ ...rules, kind: f.kind }) : undefined, url: f.mode === 'remote' ? f.url : undefined };
    return list ? put(`lists/${list.id}`, body) : post('lists', body);
  }, (l) => { if (l.error) sayError(new Error(`Saved, but it could not be filled: ${l.error}`)); else say('List saved'); nav(`/lists/${l.id}`); });
  const live = forServer(useDebounced(rules, 350));
  const [why, setWhy] = useState<Title>();
  const [open, setOpen] = useState(false);
  const gaps = f.mode === 'smart' && !!rules.advanced && hasUnfinished(rules.advanced);
  const preview = useQuery({ queryKey: ['preview', live], queryFn: () => post<{ total: number; items: Title[] }>('lists/preview', { rules: live }), enabled: f.mode === 'smart', placeholderData: keepPreviousData });
  const [other, setOther] = useState<Rules>(); // while editing, switching there and back must not lose rules
  const kind = (k: Kind) => { if (k === f.kind) return; setF({ ...f, kind: k }); setRules(list && other ? other : switchKind(rules, k)); setOther(rules); };
  const contents = <Seg<Kind> label="Contents" value={f.kind} options={[['movie', 'Movies'], ['show', 'Shows']]} onChange={kind} />;
  return <form onSubmit={(e) => { e.preventDefault(); if (gaps) sayError(new Error('An advanced rule has no value yet. Fill it in or remove it.')); else save.mutate(); }}>
    <Head title={list ? `Edit ${list.name}` : 'New list'}><button type="button" className="btn quiet" onClick={() => nav(-1)}>Cancel</button><button className="btn main" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save list'}</button></Head>
    {!list && f.mode === 'smart' && !given && <div className="row" style={{ marginBottom: 26 }}><span className="soft small">Start from</span>{PRESETS.map(([n, k, p]) => <button key={n} type="button" className="chip" onClick={() => { setF({ ...f, name: n, kind: k }); setRules({ ...emptyRules(k), ...p }); }}>{n}</button>)}</div>}
    <div className="setup">
        {!list && <div className="row"><Seg label="Type of list" value={f.mode} options={[['smart', 'Smart'], ['static', 'Manual'], ['remote', 'Linked']]} onChange={(mode) => setF({ ...f, mode })} />{contents}</div>}
        {list && (f.mode !== 'static' || !list.items) && <div className="field">{contents}{f.kind !== list.kind && <small>Saving replaces the {list.kind}s in this list with {f.kind}s{list.targets?.length ? `, and stops sending it to ${list.kind === 'movie' ? 'Radarr' : 'Sonarr'}` : ''}. {f.kind === 'movie' ? 'Radarr' : 'Sonarr'} needs a new feed address, under “Use in {f.kind === 'movie' ? 'Radarr' : 'Sonarr'}”.</small>}</div>}
        <div className="two"><Field label="Name"><input required maxLength={100} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Description"><input maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
        <div className="row between"><Check_ label="Let other users see this list" value={f.shared} onChange={(shared) => setF({ ...f, shared })} />
          {f.mode === 'smart' && <label className="most">Keep at most<input type="number" required min={1} max={5000} value={rules.limit || ''} onChange={(e) => setRules({ ...rules, limit: Number(e.target.value) })} />titles</label>}</div>
        {f.mode === 'remote' && <Field label="Address" hint="MDBList JSON, Radarr or Sonarr custom lists, IMDb CSV, or a page of IMDb IDs. If the source goes away, the last contents are kept."><input type="url" required placeholder="https://mdblist.com/lists/user/name/json" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>}
        {f.mode === 'static' && <p className="soft">Save the list, then use “Add to list” on any title. Imported IMDb and Trakt lists also end up as manual lists.</p>}
    </div>
    {f.mode === 'smart' && <Filters rules={rules} selfId={list?.id} set={(p) => setRules((was) => merge(was, p))} open={open} setOpen={setOpen}>
      <Load q={preview}>{(d) => <div className={preview.isPlaceholderData ? 'skeleton' : ''}><p style={{ marginBottom: 14 }} aria-live="polite"><b className="num">{num(d.total)}</b> {d.total === 1 ? 'title fits' : 'titles fit'}{d.total > rules.limit && <span className="soft">, and the first {num(rules.limit)} are kept</span>}</p>{d.total ? <Grid items={d.items} why={setWhy} /> : <Empty title="Nothing fits" text="Loosen the rating, votes or year, or clear a genre." />}</div>}</Load></Filters>}
    {why && <Why titleId={why.id} rules={live} onClose={() => setWhy(undefined)} />}
  </form>;
}

export function ListPage({ user }: { user: User }) {
  const { id } = useParams();
  const nav = useNavigate();
  const [dialog, setDialog] = useState<'delete' | 'connect' | null>(null);
  const [find, setFind] = useKept(`list.${id}.find`, ''), term = useDebounced(find.trim(), 200);
  const q = useInfiniteQuery({ queryKey: ['list', id, term], queryFn: ({ pageParam }) => api<List & { titles: Title[]; found: number | null }>(`lists/${id}?${new URLSearchParams({ page: String(pageParam), q: term })}`), initialPageParam: 1, getNextPageParam: (l, p) => (p.length * 120 < (l.found ?? l.items) ? p.length + 1 : undefined),
    placeholderData: (was, of) => (of?.queryKey[1] === id ? was : undefined) }); // while typing, but never another list's titles
  const [why, setWhy] = useState<Title>();
  const again = useAct(() => post(`lists/${id}/refresh`), 'List refreshed');
  const gone = useAct(() => del(`lists/${id}`), () => { say('List deleted'); nav('/lists'); });
  const remove = useAct((t: Title) => del(`lists/${id}/items/${t.id}`), 'Removed from the list');
  return <Load q={q}>{(d) => {
    const l = d.pages[0]!;
    return <>
      <Head title={l.name} sub={<>{l.description && <>{l.description}<br /></>}{MODES[l.mode]} list, {what(l)}{l.mode !== 'static' && `, refreshed ${fmtAgo(l.refreshedAt)}`}</>}>
        {l.mine && <><button className="btn main" onClick={() => setDialog('connect')}>Use in {l.kind === 'movie' ? 'Radarr' : 'Sonarr'}</button>{l.mode !== 'static' && <button className="btn icon" aria-label="Refresh" disabled={again.isPending} onClick={() => again.mutate()}><RefreshCw size={17} /></button>}<Link className="btn icon" aria-label="Edit" to={`/lists/${l.id}/edit`}><Pencil size={17} /></Link></>}
        <a className="btn" href={`/api/v1/lists/${l.id}/export.csv`}>CSV</a>{l.mine && <button className="btn icon danger" aria-label="Delete" onClick={() => setDialog('delete')}><Trash2 size={17} /></button>}
      </Head>
      {l.error && <div className="notice err">The last refresh failed, so this shows the earlier contents. {l.error}</div>}
      {l.items > 0 && <div className="row in-list"><input type="search" aria-label="Search this list" placeholder="Search this list" value={find} onChange={(e) => setFind(e.target.value)} /><span className="small soft" aria-live="polite">{l.found !== null && `${num(l.found)} of ${what(l)}`}</span></div>}
      {l.titles.length ? <Grid items={d.pages.flatMap((p) => p.titles)} why={l.mine && l.mode === 'smart' ? setWhy : undefined} extra={l.mine && l.mode === 'static' ? (t) => <button className="quick" aria-label={`Remove ${t.title}`} onClick={() => remove.mutate(t)}><X size={17} /></button> : undefined} /> : l.found === 0 ? <Empty title="Not in this list" text="Check the spelling, or clear the search to see everything." /> : <Empty title="This list is empty" text={l.mode === 'static' ? 'Open any title and choose “Add to list”.' : 'No titles fit the rules at the moment.'} />}
      {q.hasNextPage && <div className="more"><button className="btn" onClick={() => void q.fetchNextPage()}>Show more</button></div>}
      {dialog === 'delete' && <Confirm title={`Delete ${l.name}?`} text="Sonarr and Radarr stop receiving it. Titles they already added stay where they are." action="Delete list" onYes={() => gone.mutate()} onClose={() => setDialog(null)} />}
      {why && <Why titleId={why.id} listId={l.id} onClose={() => setWhy(undefined)} />}
      {dialog === 'connect' && <Connect l={l} user={user} onClose={() => setDialog(null)} />}
    </>;
  }}</Load>;
}
function Connect({ l, user, onClose }: { l: List; user: User; onClose: () => void }) {
  const app = l.kind === 'movie' ? 'Radarr' : 'Sonarr';
  const arr = useQuery({ queryKey: ['features'], queryFn: () => api('features') });
  const usable = (arr.data?.instances ?? []).filter((i: any) => i.type === app.toLowerCase());
  const [on, setOn] = useState<Record<number, number>>(() => Object.fromEntries((l.targets ?? []).map((t: any) => [t.instanceId, t.maxPerRun])));
  const save = useAct(() => put(`lists/${l.id}/targets`, { targets: Object.entries(on).map(([i, m]) => ({ instanceId: Number(i), maxPerRun: m })) }), () => { say('Saved. Titles are sent with the next sync.'); onClose(); });
  const reset = useAct(() => post(`lists/${l.id}/feed-token`), 'The old address no longer works');
  return <Dialog title={`Use in ${app}`} onClose={onClose}>
    <div className="group"><h3>Let {app} fetch it</h3><p className="small soft">In {app}, open Settings, Import Lists, and add {app === 'Radarr' ? '“StevenLu Custom” or “Custom Lists”' : '“Custom List”'} with this address. Anyone who has the address can read the list.</p><Copy label="Feed address" value={`${location.origin}/feeds/${l.feedToken}/${app.toLowerCase()}.json`} /><div><button className="btn quiet" onClick={() => reset.mutate()}>Replace this address</button></div></div>
    {user.role === 'admin' && <div className="group"><h3>Or send titles automatically</h3>{usable.length ? <><p className="small soft">Uses the quality profile and folder set for the instance. A title is sent once, so removing it in {app} sticks.</p>{usable.map((i: any) => <div key={i.id} className="row between"><Check_ label={i.name} value={i.id in on} onChange={(v) => setOn((o) => { const n = { ...o }; if (v) n[i.id] = 25; else delete n[i.id]; return n; })} />{i.id in on && <label className="row small soft">At most <input type="number" style={{ width: 80 }} min={1} max={500} value={on[i.id] || ''} onChange={(e) => setOn({ ...on, [i.id]: Number(e.target.value) })} /> an hour</label>}</div>)}<div><button className="btn main" disabled={save.isPending} onClick={() => save.mutate()}>Save</button></div></> : <p className="small soft">Connect {app} in <Link to="/settings/apps">Settings</Link> to use this.</p>}</div>}
  </Dialog>;
}
