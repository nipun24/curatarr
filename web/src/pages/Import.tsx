import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { FileUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, del, fmtAgo, num, post, put, refresh, type Title } from '../api.ts';
import { Check_, Confirm, Dialog, Empty, Head, Load, Poster, say, sayError, Seg, useAct, useDebounced } from '../ui.tsx';

const SOURCES: [string, string][] = [
  ['IMDb', 'On your ratings, watchlist or any list, choose Export, then upload the CSV.'],
  ['Trakt', 'Settings, Data, Export. Upload the zip as it is.'],
  ['TV Time', 'TV Time closed in July 2026. If you saved your data export before then, upload gdpr-data.zip or tracking-prod-records-v2.csv.'],
  ['Letterboxd', 'Settings, Data, Export your data. Upload the zip.'],
  ['Simkl', 'Settings, Backup. Upload the JSON or zip.'],
  ['Anything else', 'A CSV with imdb_id, tmdb_id, tvdb_id or title and year. Optional columns: season, episode, watched_at, rating, watchlist.'],
];
interface Report { plays: number; duplicates: number; ratings: number; watchlist: number; shows: number; listItems: number; skippedCount: number; skipped: { title: string; reason: string; count: number }[] }
interface Item {
  id: number; name: string; source: string | null; status: 'reading' | 'ready' | 'applying' | 'done' | 'failed' | 'undone'; error: string | null; message: string | null; progress: number | null; createdAt: string;
  summary: (Report & { titles: { id: number; name: number; found?: number; guess?: number; new: number; none: number } }) | null; report: Report | null; changed: number; canUndo: boolean;
}
interface Match { index: number; kind: 'movie' | 'show'; title: string; year: number | null; entries: number; how: 'id' | 'name' | 'found' | 'guess' | 'new' | 'none'; changed: boolean; leftOut: boolean; match: Title | null }
const busy = (i: Item) => i.status === 'reading' || i.status === 'applying';

export function Import() {
  const [over, setOver] = useState(false), [rated, setRated] = useState(true);
  const list = useQuery({ queryKey: ['imports'], queryFn: () => api<Item[]>('imports'), refetchInterval: (q) => (q.state.data?.some(busy) ? 1000 : false) });
  const features = useQuery({ queryKey: ['features'], queryFn: () => api('features') });
  const up = useAct(async (files: File[]) => { for (const f of files) { const b = new FormData(); b.append('file', f); await api(`imports?ratingsAsWatched=${rated}`, 'POST', b); } });
  const open = list.data?.some(busy);
  const was = useRef(open);
  useEffect(() => { if (was.current && !open) void refresh(); was.current = open; }, [open]);
  return <>
    <Head title="Import" sub="Bring your history, ratings, watchlists and lists. You see what will change before anything is saved, and can undo it afterwards."><a className="btn" href="/api/v1/export.json">Export my data</a></Head>
    <div className="builder even">
      <div className="stack">
        <label className={`drop ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); up.mutate([...e.dataTransfer.files]); }}>
          <FileUp size={28} /><b>{up.isPending ? 'Uploading…' : 'Drop export files here, or choose them'}</b><span className="small soft">CSV, JSON or zip. The source is recognised for you.</span><input type="file" multiple accept=".csv,.json,.zip" onChange={(e) => { if (e.target.files?.length) up.mutate([...e.target.files]); e.target.value = ''; }} />
        </label>
        <Check_ label="Count movies rated on IMDb as watched" hint="IMDb does not record viewings, so the rating date is used." value={rated} onChange={setRated} />
        {features.data?.trakt ? <TraktConnect /> : <p className="small soft">To copy a Trakt account directly, an administrator can add a Trakt app in <Link to="/settings/services">Settings</Link>. The export file needs no setup.</p>}
        <Load q={list}>{(d) => <>{d.map((i) => <Card key={i.id} i={i} />)}</>}</Load>
      </div>
      <div className="rows">{SOURCES.map(([n, t]) => <div key={n} style={{ display: 'block' }}><h3>{n}</h3><p className="small soft">{t}</p></div>)}</div>
    </div>
  </>;
}
const parts = (r: Report) => ([[r.plays, 'viewings'], [r.ratings, 'ratings'], [r.watchlist, 'watchlist entries'], [r.shows, 'show statuses'], [r.listItems, 'list entries']] as const).filter(([n]) => n).map(([n, l]) => `${num(n)} ${l}`).join(', ');

function Card({ i }: { i: Item }) {
  const [dialog, setDialog] = useState<'review' | 'undo' | null>(null);
  const apply = useAct(() => post(`imports/${i.id}/apply`)), discard = useAct(() => del(`imports/${i.id}`), 'Import discarded');
  const undo = useAct(() => post(`imports/${i.id}/undo`), 'Import undone');
  const r = i.report ?? i.summary, t = i.summary?.titles;
  return <div className="panel stack" style={{ gap: 10 }}>
    <div className="row between"><h3>{i.source ?? 'Import'} <span className="small soft" style={{ fontWeight: 400 }}>{i.name}</span></h3><span className="small soft">{fmtAgo(i.createdAt)}</span></div>
    {busy(i) && <><div className="bar"><i style={{ width: `${(i.progress ?? 0) * 100}%` }} /></div><p className="small soft" role="status">{i.message ?? 'Waiting to start'}</p></>}
    {i.error && <p className="bad">{i.error}</p>}
    {i.status === 'ready' && r && <><p>{parts(r) ? `Ready to add ${parts(r)}.` : 'Nothing new to add.'}{r.duplicates > 0 && <span className="soft"> {num(r.duplicates)} viewings are already recorded.</span>}</p>
      {t && (t.guess ?? 0) + t.none > 0 && <p className="small">{[t.guess && `${num(t.guess)} ${t.guess === 1 ? 'title is a best guess, as several share its name' : 'titles are best guesses, as several share their names'}`, t.none && `${num(t.none)} ${t.none === 1 ? 'was' : 'were'} not found`].filter(Boolean).join(', and ')}. Check before importing.</p>}
      {i.changed > 0 && <p className="small soft">You changed {num(i.changed)} {i.changed === 1 ? 'match' : 'matches'}. The numbers above are from before that.</p>}
      {t && t.new > 0 && <p className="small soft">{num(t.new)} {t.new === 1 ? 'title is new to your catalogue' : 'titles are new to your catalogue'} and will be added.</p>}
      <div className="row"><button className="btn main" disabled={apply.isPending} onClick={() => apply.mutate()}>Import</button><button className="btn" onClick={() => setDialog('review')}>Check matches</button><button className="btn quiet danger" disabled={discard.isPending} onClick={() => discard.mutate()}>Discard</button></div></>}
    {i.status === 'done' && r && <p>{parts(r) ? `Added ${parts(r)}.` : 'Nothing new to add.'}{r.duplicates > 0 && <span className="soft"> {num(r.duplicates)} viewings were already recorded.</span>}</p>}
    {i.status === 'undone' && <p className="soft">This import was undone.</p>}
    {i.report && i.report.skippedCount > 0 && i.status === 'done' && <details><summary className="small">{num(i.report.skippedCount)} entries were skipped</summary><div className="rows" style={{ maxHeight: 300, overflow: 'auto', marginTop: 8 }}>{i.report.skipped.map((s, n) => <div key={n} className="small"><span className="grow">{s.title}{s.count > 1 && ` × ${s.count}`}</span><span className="soft">{s.reason}</span></div>)}</div></details>}
    {i.canUndo && <div><button className="btn" disabled={undo.isPending} onClick={() => setDialog('undo')}>Undo import</button></div>}
    {dialog === 'review' && <Review i={i} onClose={() => setDialog(null)} />}
    {dialog === 'undo' && <Confirm title="Undo this import?" text="Everything it added is removed, and ratings it replaced are put back. Anything you changed since then is kept." action="Undo import" onYes={() => undo.mutate()} onClose={() => setDialog(null)} />}
  </div>;
}

const HOW = { id: 'Matched by ID', name: 'Matched by name', found: 'Found online', guess: 'Best guess', new: 'New to the catalogue', none: 'Not found' };
function Review({ i, onClose }: { i: Item; onClose: () => void }) {
  const [show, setShow] = useState<'check' | 'all'>('check'), [page, setPage] = useState(1), [edit, setEdit] = useState<number>();
  const q = useQuery({ queryKey: ['matches', i.id, show, page], queryFn: () => api<{ total: number; items: Match[] }>(`imports/${i.id}/matches?show=${show}&page=${page}`), placeholderData: keepPreviousData });
  const choose = useAct(({ m, titleId }: { m: Match; titleId?: number | null }) => put(`imports/${i.id}/matches/${m.index}`, { titleId }), () => setEdit(undefined));
  return <Dialog title="Check matches" wide onClose={onClose}>
    <Seg label="Show" value={show} options={[['check', 'Needs checking'], ['all', 'All titles']]} onChange={(v) => { setShow(v); setPage(1); }} />
    <Load q={q}>{(d) => d.items.length ? <><div className="rows">{d.items.map((m) => <div key={m.index} style={{ flexWrap: 'wrap' }}>
      <span className="grow" style={{ minWidth: 150 }}><b>{m.title}</b> <span className="soft num">{m.year}</span><br /><span className="small soft">{num(m.entries)} {m.entries === 1 ? 'entry' : 'entries'}</span></span>
      <span className="grow row" style={{ flexWrap: 'nowrap', minWidth: 190 }}>{m.match && <span style={{ width: 30, flex: 'none' }}><Poster id={m.match.id} title={m.match.title} tiny /></span>}<span style={{ minWidth: 0 }}>{m.leftOut ? <span className="soft">Left out</span> : m.match ? <>{m.match.title} <span className="soft num">{m.match.year}</span></> : null}<br /><span className={`small ${m.how === 'none' && !m.changed ? 'bad' : 'soft'}`}>{m.changed ? 'Chosen by you' : HOW[m.how]}</span></span></span>
      <span className="row"><button className="btn quiet" aria-expanded={edit === m.index} onClick={() => setEdit(edit === m.index ? undefined : m.index)}>{m.match ? 'Change' : 'Find'}</button>{m.changed ? <button className="btn quiet" onClick={() => choose.mutate({ m })}>Reset</button> : m.how !== 'none' && <button className="btn quiet" onClick={() => choose.mutate({ m, titleId: null })}>Leave out</button>}</span>
      {edit === m.index && <Finder m={m} onPick={(t) => { choose.mutate({ m, titleId: t.id }); say(`${m.title} is now ${t.title}`); }} />}</div>)}</div>
      {d.total > 50 && <div className="row between"><button className="btn" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button><span className="small soft num">{page} of {Math.ceil(d.total / 50)}</span><button className="btn" disabled={page * 50 >= d.total} onClick={() => setPage(page + 1)}>Next</button></div>}</>
      : <Empty title="Nothing to check" text="Every title has a clear match. Choose All titles to look through them." />}</Load>
  </Dialog>;
}
function Finder({ m, onPick }: { m: Match; onPick: (t: Title) => void }) {
  const [text, setText] = useState(m.title);
  const term = useDebounced(text.trim(), 200);
  const q = useQuery({ queryKey: ['search', term, m.kind], queryFn: () => api<Title[]>(`search?${new URLSearchParams({ q: term, kind: m.kind, limit: '8' })}`), enabled: term.length > 1, placeholderData: keepPreviousData });
  return <div className="finder"><input autoFocus type="search" aria-label={`Find the right title for ${m.title}`} placeholder="Title, or an IMDb link" value={text} onChange={(e) => setText(e.target.value)} />
    {q.data?.filter((t) => t.kind === m.kind).map((t) => <button type="button" key={t.id} onClick={() => onPick(t)}><span style={{ width: 26, flex: 'none' }}><Poster id={t.id} title={t.title} tiny /></span><span className="grow">{t.title} <span className="soft num">{t.year}</span></span></button>)}
    {q.data?.length === 0 && <p className="small soft">No matches. Try another spelling.</p>}</div>;
}
function TraktConnect() {
  const [code, setCode] = useState<any>();
  const start = useAct(() => post('imports/trakt/start'), setCode);
  useEffect(() => {
    if (!code) return;
    const until = Date.now() + code.expiresIn * 1000;
    const t = setInterval(async () => {
      try { const r = await post('imports/trakt/poll', { deviceCode: code.deviceCode }); if (r.ready) { setCode(undefined); void refresh(); } else if (Date.now() > until) setCode(undefined); } catch (e) { sayError(e); setCode(undefined); }
    }, (code.interval + 1) * 1000);
    return () => clearInterval(t);
  }, [code]);
  return code ? <div className="panel"><p>Enter <b className="num" style={{ fontSize: 20, letterSpacing: '.08em' }}>{code.userCode}</b> at <a href={code.url} target="_blank" rel="noreferrer">{code.url}</a>. Curatarr reads the account once you approve it, then shows you what it found.</p></div> : <div><button className="btn" disabled={start.isPending} onClick={() => start.mutate()}>Copy from my Trakt account</button></div>;
}
