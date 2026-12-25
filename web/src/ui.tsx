import { useMutation, useQuery } from '@tanstack/react-query';
import { Bookmark, Check, CircleHelp, HardDrive, MoreHorizontal, Star, X } from 'lucide-react';
import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigationType } from 'react-router';
import { api, code, compact, del, num, post, put, refresh, type List, type Title } from './api.ts';

// ---- Messages ----
type Toast = { id: number; text: string; error?: boolean; undo?: () => void; more?: { label: string; run: () => void } };
let push: (t: Omit<Toast, 'id'>) => void = () => {};
export const say = (text: string, undo?: () => void, more?: Toast['more']) => push({ text, undo, more });
export const sayError = (e: unknown) => push({ text: e instanceof Error ? e.message : String(e), error: true });
export function Toasts() {
  const [items, set] = useState<Toast[]>([]);
  useEffect(() => {
    push = (t) => { const id = Math.random(); set((x) => [...x.slice(-2), { ...t, id }]); setTimeout(() => set((x) => x.filter((y) => y.id !== id)), t.error || t.undo || t.more ? 8000 : 3500); };
  }, []);
  const ref = useRef<HTMLDivElement>(null);
  // A popover shown last is drawn above an open dialog.
  useEffect(() => { const el = ref.current; if (!el?.showPopover) return; if (el.matches(':popover-open')) el.hidePopover(); if (items.length) el.showPopover(); }, [items]);
  const drop = (id: number) => set((x) => x.filter((y) => y.id !== id));
  return <div ref={ref} popover="manual" className="toasts" role="status" aria-live="polite">{items.map((t) => (
    <div key={t.id} className={`toast ${t.error ? 'err' : ''}`}>{t.text}{t.more && <button onClick={() => { t.more!.run(); drop(t.id); }}>{t.more.label}</button>}{t.undo && <button onClick={() => { t.undo!(); drop(t.id); }}>Undo</button>}{t.error && <button aria-label="Dismiss" onClick={() => drop(t.id)}><X size={16} /></button>}</div>
  ))}</div>;
}
/** Runs an action, reports failures, and refreshes what is on screen. */
export function useAct<A = void>(fn: (a: A) => Promise<any>, done?: string | ((r: any, a: A) => void)) {
  return useMutation({ mutationFn: fn, onError: sayError, onSuccess: (r, a) => { void refresh(); if (typeof done === 'string') say(done); else done?.(r, a); } });
}

// ---- Small parts ----
export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => <label className="field">{label}{children}{hint && <small>{hint}</small>}</label>;
export const Check_ = ({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) => (
  <label className="check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /><span>{label}{hint && <small>{hint}</small>}</span></label>
);
/** Names the browser tab, so that tabs, history and bookmarks can be told apart, and screen readers say where they are. */
export const usePageName = (name?: string) => useEffect(() => { if (name) document.title = `${name} · Curatarr`; }, [name]);
export const Head = ({ title, sub, children, level = 1 }: { title: ReactNode; sub?: ReactNode; children?: ReactNode; level?: 1 | 2 }) => {
  usePageName(level === 1 && typeof title === 'string' ? title : undefined);
  return <div className="head"><div>{level === 1 ? <h1>{title}</h1> : <h2>{title}</h2>}{sub && <p>{sub}</p>}</div>{children && <div className="row">{children}</div>}</div>;
};
export const Empty = ({ title, text, children }: { title: string; text: string; children?: ReactNode }) => <div className="empty"><h2>{title}</h2><p>{text}</p>{children && <div className="row">{children}</div>}</div>;
export function Failed({ error, retry }: { error: Error; retry: () => void }) { return <div className="notice err"><span className="grow">{error.message}</span><button className="btn" onClick={retry}>Try again</button></div>; }
/** A grey shape that stands in for content on its way. */
export const Bone = ({ w = '100%', h = 14, r }: { w?: number | string; h?: number | string; r?: number }) => <span className="bone" style={{ width: w, height: h, borderRadius: r }} />;
export const Bones = ({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) => <div className={`bones ${className}`} role="status" aria-label={label}>{children}</div>;
export function Load<T>({ q, wait, children }: { q: { data?: T; error: Error | null; refetch: () => unknown }; wait?: ReactNode; children: (d: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>;
  return q.error ? <Failed error={q.error} retry={() => void q.refetch()} /> : wait ?? <p className="soft" role="status">Loading…</p>;
}
export const Seg = <T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) => (
  <div className="seg" role="group" aria-label={label}>{options.map(([v, l]) => <button key={v} type="button" className={v === value ? 'active' : ''} aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>)}</div>
);
export function Dialog({ title, onClose, children, wide, className }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Before the screen is drawn, so that it is still part of the tap that opened it. Phones show no keyboard for a focus that comes later.
  useLayoutEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); d.querySelector<HTMLElement>('[data-focus]')?.focus(); }, []);
  // In a search box with text, browsers use Escape to empty the box and leave the dialog open.
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); ref.current!.close(); } };
  return <dialog ref={ref} className={wide ? 'wide' : className} aria-label={title} onClose={onClose} onKeyDown={key} onClick={(e) => e.target === ref.current && ref.current.close()}>
    <div className="stack"><div className="row between"><h2>{title}</h2><button className="btn quiet icon" aria-label="Close" onClick={() => ref.current!.close()}><X size={18} /></button></div>{children}</div>
  </dialog>;
}
export function Confirm({ title, text, action, onYes, onClose }: { title: string; text: string; action: string; onYes: () => void; onClose: () => void }) {
  return <Dialog title={title} onClose={onClose}><p className="soft">{text}</p><div className="row"><button className="btn danger" onClick={() => { onYes(); onClose(); }}>{action}</button><button className="btn" onClick={onClose}>Keep it</button></div></Dialog>;
}
export function Copy({ value, label }: { value: string; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  // navigator.clipboard is missing on plain http, which is how many home servers run.
  const copy = async () => { try { await navigator.clipboard.writeText(value); } catch { ref.current!.select(); document.execCommand('copy'); } say('Copied'); };
  return <div className="copy"><input ref={ref} readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} /><button type="button" className="btn" onClick={() => void copy()}>Copy</button></div>;
}
const left = new Map<string, unknown>();
/** State that is still there when somebody comes back to a page with the Back button, but starts afresh from a link. */
export function useKept<T>(name: string, start: T) {
  const back = useNavigationType() === 'POP';
  const [v, set] = useState<T>(() => (back && left.has(name) ? left.get(name) as T : start));
  useEffect(() => { left.set(name, v); }, [name, v]);
  return [v, set] as const;
}
export const useDebounced = <T,>(v: T, ms = 300) => { const [d, set] = useState(v); useEffect(() => { const t = setTimeout(() => set(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; };
export const useLists = () => useQuery({ queryKey: ['lists'], queryFn: () => api<List[]>('lists') });

export const Stars = ({ value, onRate }: { value: number | null; onRate: (n: number | null) => void }) => <div className="stars" role="group" aria-label="Your rating">{Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <button key={n} type="button" className={(value ?? 0) >= n ? 'on' : ''} aria-label={`Rate ${n} out of 10`} aria-pressed={value === n} onClick={() => onRate(value === n ? null : n)}><Star /></button>)}<b className="num" aria-hidden>{value && `${value}/10`}</b></div>;
/** Records a movie, or the next episode of a show, with one tap. */
export function useTrack(t: { id: number; title: string; watchlist?: boolean }) {
  const undo = useAct(async (playId: number) => { await del(`plays/${playId}`); if (t.watchlist) await put(`titles/${t.id}/state`, { watchlist: true }); });
  return useAct(() => post(`titles/${t.id}/track`), (r) => say(`${t.title}${r.episode ? ` ${code(r.episode.season, r.episode.number)}` : ''} watched`, () => undo.mutate(r.playId)));
}

/** Removes viewings, with a way back. */
export function useRemovePlays() {
  const undo = useAct((ids: number[]) => post('plays/restore', { ids }), 'Back in your history');
  return useAct((ids: number[]) => post('plays/remove', { ids }), (_, ids) => say(ids.length > 1 ? `${ids.length} viewings removed` : 'Removed from your history', () => undo.mutate(ids)));
}

// ---- Titles ----
const HUES = [348, 14, 32, 152, 176, 204, 232, 266, 300];
export function Poster({ id, title, year, tiny }: { id: number; title: string; year?: number | null; tiny?: boolean }) {
  const [state, set] = useState<'wait' | 'ok' | 'none'>('wait');
  const hue = HUES[id % HUES.length];
  return <span className={`poster ${tiny ? 'tiny' : ''}`} style={{ background: `hsl(${hue} 38% ${26 + (id % 3) * 4}%)` }}>
    {state !== 'ok' && <span className="type" aria-hidden><b>{title}</b><i>{year}</i></span>}
    {state !== 'none' && <img src={`/api/v1/titles/${id}/poster`} alt="" loading="lazy" style={{ opacity: state === 'ok' ? 1 : 0 }} onLoad={() => set('ok')} onError={() => set('none')} />}
  </span>;
}
/** Takes a suggestion away for good, or until Undo. */
function useReject(t: { id: number; title: string }) {
  const undo = useAct(() => put(`titles/${t.id}/rejected`, { rejected: false }));
  return useAct(() => put(`titles/${t.id}/rejected`, { rejected: true }), () => say(`${t.title} will not be suggested again`, () => undo.mutate()));
}
/** `offer` is for suggestions: its reason shows on hover, and it can be turned down. */
export function Card({ t, extra, why, offer }: { t: Title; extra?: ReactNode; why?: (t: Title) => void; offer?: { reason: string | null } }) {
  const no = useReject(t);
  const seen = useTrack(t);
  const act = useAct(() => put(`titles/${t.id}/state`, { watchlist: !t.watchlist }), t.watchlist ? 'Taken off your watchlist' : 'On your watchlist');
  const [menu, setMenu] = useState(false);
  // With a mouse, these are buttons that appear over the poster. A touch screen would always show them, so all but tracking move into a menu.
  const actions: [ReactNode, string, () => void][] = extra ? [] : [
    [<Bookmark size={19} fill={t.watchlist ? 'currentColor' : 'none'} />, t.watchlist ? 'Take off my watchlist' : 'Add to my watchlist', () => act.mutate()],
    ...(offer ? [[<X size={19} />, 'Not interested', () => no.mutate()] as [ReactNode, string, () => void]] : []),
    ...(why ? [[<CircleHelp size={19} />, 'Why is this here?', () => why(t)] as [ReactNode, string, () => void]] : []),
  ];
  return <div className="card">
    <Link to={`/title/${t.id}`} title={offer?.reason ?? undefined}>
      <span style={{ position: 'relative', display: 'block' }}><Poster id={t.id} title={t.title} year={t.year} />
        <span className="flags">{t.watchlist && !extra && <span className="flag touch" title="On your watchlist"><Bookmark size={14} fill="currentColor" /></span>}{t.watched && <span className="flag" title="Watched"><Check size={15} strokeWidth={3} /></span>}{t.library && <span className="flag lib" title={t.library === 'available' ? 'In your library' : 'Monitored, not downloaded yet'} style={{ opacity: t.library === 'available' ? 1 : .6 }}><HardDrive size={14} /></span>}</span></span>
      <div className="name">{t.title}</div>
      <div className="meta num"><span>{t.year ?? 'No date'}</span>{t.rating && <span title={`${num(t.votes)} votes`}>{t.rating.toFixed(1)} <span className="small">({compact(t.votes)})</span></span>}</div>
    </Link>
    {why && <button type="button" className="ask mouse" aria-label={`Why is ${t.title} here?`} onClick={() => why(t)}>Why?</button>}
    {offer && <button type="button" className="quick mouse left" title="Not interested" aria-label={`Not interested in ${t.title}`} disabled={no.isPending} onClick={() => no.mutate()}><X size={17} /></button>}
    {extra ?? <button type="button" className={`quick mouse ${t.watchlist ? 'on' : ''}`} aria-pressed={t.watchlist} aria-label={`${t.watchlist ? 'Remove from' : 'Add to'} watchlist: ${t.title}`} disabled={act.isPending} onClick={() => act.mutate()}><Bookmark size={17} fill={t.watchlist ? 'currentColor' : 'none'} /></button>}
    {t.kind === 'movie' && !extra && !t.watched && <button type="button" className="quick second" title="Mark watched" aria-label={`Mark ${t.title} watched`} disabled={seen.isPending} onClick={() => seen.mutate()}><Check size={18} /></button>}
    {actions.length > 0 && <button type="button" className="touch menu" aria-haspopup="dialog" aria-label={`Actions for ${t.title}`} onClick={() => setMenu(true)}><MoreHorizontal size={19} /></button>}
    {menu && <Dialog title={t.title} className="sheet" onClose={() => setMenu(false)}><div className="actions">{actions.map(([icon, label, run]) => <button type="button" key={label} onClick={() => { setMenu(false); run(); }}>{icon}{label}</button>)}</div></Dialog>}
  </div>;
}
export const Grid = ({ items, extra, why }: { items: Title[]; extra?: (t: Title) => ReactNode; why?: (t: Title) => void }) => <div className="grid">{items.map((t) => <Card key={t.id} t={t} extra={extra?.(t)} why={why} />)}</div>;

/**
 * A show at a glance, one letter per episode: w watched, a aired, u upcoming. Each episode is a tick while there is room to tell
 * them apart. Beyond that, each season is a bar filled by the share watched, and beyond that the whole show is one bar.
 */
export function Strip({ seasons }: { seasons: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const o = new ResizeObserver(measure);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const total = seasons.join(''), n = seasons.length;
  const count = (s: string) => { const watched = s.split('w').length - 1, aired = watched + s.split('a').length - 1; return { watched, aired }; };
  const { watched, aired } = count(total);
  const ticks = (width - 5 * (n - 1)) / total.length >= 4, bySeason = (width - 3 * (n - 1)) / n >= 7;
  return <div ref={ref} className={`strip ${ticks ? '' : 'dense'}`} role="img" aria-label={`${watched} of ${aired} aired episodes watched`}>
    {width > 0 && (ticks
      ? seasons.map((s, i) => <span key={i} style={{ '--n': s.length } as CSSProperties}>{[...s].map((c, j) => <i key={j} className={c} />)}</span>)
      : (bySeason ? seasons : [total]).map((s, i) => {
        const c = count(s);
        // A started season never looks empty, and an unfinished one never looks full.
        const fill = !c.watched ? '0' : c.watched === c.aired ? '100%' : `clamp(2px, ${(c.watched / c.aired) * 100}%, calc(100% - 2px))`;
        return <span key={i} className={c.aired ? '' : 'u'} style={{ '--n': s.length } as CSSProperties} title={`${bySeason && n > 1 ? `Season ${i + 1}: ` : ''}${c.aired ? `${c.watched} of ${c.aired} watched` : 'not aired yet'}`}><b style={{ width: fill }} /></span>;
      }))}
  </div>;
}

declare const __VERSION__: string;
/** The version of the page itself, so an old copy in the browser shows as old. */
export const Version = ({ className = '' }: { className?: string }) => <a className={`version ${className}`} href={`https://github.com/nipun24/curatarr/releases/tag/v${__VERSION__}`} target="_blank" rel="noreferrer" title="What is new in this version">v{__VERSION__}</a>;
