import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Check, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, code, del, patch, post, put, refresh, type Episode, type Title } from './api.ts';
import { Dialog, Poster, sayError, Stars, useDebounced } from './ui.tsx';

type Row = Title & { next?: Episode | null; known?: boolean };
interface Done { playId: number; episode: Episode | null; next?: Episode | null; known?: boolean }
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);

/** Type a few letters, tap once, and it is recorded. The date and a rating can follow, but nothing asks for them. */
export function Tracker({ suggest, focus, placeholder = 'Search a movie or show to track' }: { suggest?: boolean; focus?: boolean; placeholder?: string }) {
  const [q, setQ] = useState('');
  const term = useDebounced(q.trim(), 180), on = term.length > 1;
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  // Waits for the dialog, which moves the focus itself when it opens.
  useEffect(() => { if (focus) { const t = setTimeout(() => input.current?.focus(), 30); return () => clearTimeout(t); } }, []);
  // Kept out of the refresh after each change, so that rows stay where they are while somebody is tapping them.
  const found = useQuery({ queryKey: ['track', on ? term : ''], queryFn: () => api<Row[]>(`track?${new URLSearchParams({ q: on ? term : '' })}`), enabled: on || !!suggest, placeholderData: keepPreviousData, staleTime: 0, gcTime: 0 });
  const rows = on || suggest ? found.data : undefined;
  const move = (e: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key) && !(e.key === 'Enter' && e.target === input.current)) return;
    const all = [input.current!, ...box.current!.querySelectorAll<HTMLElement>('.track-main')], at = all.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, at + (e.key === 'ArrowUp' ? -1 : 1)))]!.focus();
  };
  return <div className="tracker" ref={box} onKeyDown={move}>
    <label className="find"><Search size={20} aria-hidden /><input ref={input} type="search" aria-label="What did you watch?" placeholder={placeholder} autoComplete="off" enterKeyHint="search" value={q} onChange={(e) => setQ(e.target.value)} /></label>
    {found.error && (on || suggest) && <p className="bad small" role="alert">{found.error.message}</p>}
    {rows && (rows.length ? <div className="track-rows" aria-live="polite">{!on && <p className="small soft">Most likely next</p>}{rows.map((t) => <TrackRow key={t.id} t={t} />)}</div> : on && !found.isFetching && <p className="soft">Nothing found. Try fewer letters, or paste an IMDb link.</p>)}
  </div>;
}

function TrackRow({ t }: { t: Row }) {
  const [done, setDone] = useState<Done>(), [busy, setBusy] = useState(false), [rating, setRating] = useState(t.myRating ?? null), [when, setWhen] = useState('now');
  const [first, setFirst] = useState(t.next); // the episode to offer while nothing is recorded
  const show = t.kind === 'show', next = done ? done.next : first, known = done?.known ?? t.known;
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); void refresh(); } catch (e) { sayError(e); } finally { setBusy(false); } };
  const track = () => act(async () => { setDone(await post<Done>(`titles/${t.id}/track`)); setWhen('now'); });
  const undo = () => act(async () => {
    const e = done!.episode;
    await del(`plays/${done!.playId}`);
    if (t.watchlist) await put(`titles/${t.id}/state`, { watchlist: true });
    if (e) setFirst(e);
    setDone(undefined);
  });
  const at = (label: string, d: Date) => act(async () => { await patch(`plays/${done!.playId}`, { watchedAt: d.toISOString() }); setWhen(label); });
  const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(21, 0, 0, 0); return d; };
  const rate = (n: number | null) => act(async () => { await put(`titles/${t.id}/state`, { rating: n }); setRating(n); });
  const upToDate = show && known && !next;
  return <div className={`track-row ${done ? 'done' : ''}`}>
    <Link to={`/title/${t.id}`} tabIndex={-1} aria-hidden><Poster id={t.id} title={t.title} tiny /></Link>
    <div className="track-name"><Link to={`/title/${t.id}`}><b>{t.title}</b></Link>
      <span className="small soft num">{[t.year, show ? !next?.name && 'Show' : 'Movie', !done && !show && t.watched && 'watched before'].filter(Boolean).join(' · ')}{show && next && next.name && <> · {next.name}</>}</span></div>
    {(show || !done) && <button className="btn track-main" disabled={busy || upToDate} onClick={() => void track()} aria-label={`Mark ${t.title}${next ? ` ${code(next.season, next.number)}` : ''} watched`}>
      {!upToDate && <Check size={17} />}{upToDate ? 'Up to date' : !show ? (t.watched ? 'Track again' : 'Track') : next ? <span className="num">{code(next.season, next.number)}</span> : 'Start'}</button>}
    {!show && done && <button type="button" className="btn quiet track-main" disabled={busy} onClick={() => void undo()}>Undo</button>}
    {done && <div className="track-more" role="status">
      <span className="ok"><Check size={15} strokeWidth={3} />{done.episode ? `${code(done.episode.season, done.episode.number)} watched` : 'Watched'}</span>
      <div className="chips">{([['now', 'Just now', new Date()], ['yesterday', 'Yesterday', yesterday()]] as const).map(([k, l, d]) => <button key={k} type="button" className={`chip ${when === k ? 'in' : ''}`} aria-pressed={when === k} disabled={busy} onClick={() => void at(k, d)}>{l}</button>)}
        <label className={`chip pick ${when === 'other' ? 'in' : ''}`}>Other date<input type="datetime-local" aria-label="Date and time" max={local(new Date())} onClick={(e) => { try { e.currentTarget.showPicker(); } catch { /* not in every browser */ } }} onChange={(e) => { const d = new Date(e.target.value); if (e.target.value && d <= new Date()) void at('other', d); }} /></label></div>
      {!show && <Stars value={rating} onRate={(n) => void rate(n)} />}
      {show && <button type="button" className="btn quiet" disabled={busy} onClick={() => void undo()}>Undo</button>}
    </div>}
  </div>;
}

export const TrackDialog = ({ onClose }: { onClose: () => void }) => <Dialog title="What did you watch?" onClose={onClose} className="track-dialog"><Tracker suggest focus /></Dialog>;
