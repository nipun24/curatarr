import { useQuery } from '@tanstack/react-query';
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { api, countryName, emptyRules, languageName, num, type Kind, type Rules, type Tagged, type TagType } from './api.ts';
import { finished, forKind, GroupEditor, TYPES } from './Advanced.tsx';
import { TAG_LABELS, TagSearch } from './TagSearch.tsx';
import { Check_, Field, useLists } from './ui.tsx';

type Set = (p: Partial<Rules>) => void;
const Num = ({ v, on, label, step = 1, placeholder }: { v?: number | null; on: (n: number | null) => void; label: string; step?: number; placeholder?: string }) => (
  <input type="number" inputMode="decimal" min={0} step={step} aria-label={label} placeholder={placeholder ?? label} value={v ?? ''} onChange={(e) => on(e.target.value === '' ? null : Number(e.target.value))} />
);
const Range = ({ label, a, b, set, step, hint }: { label: string; a: [keyof Rules, any]; b: [keyof Rules, any]; set: Set; step?: number; hint?: string }) => (
  <div className="field" role="group" aria-label={label}>{label}<div className="pair"><Num label={`${label} from`} placeholder="From" step={step} v={a[1]} on={(n) => set({ [a[0]]: n })} /><Num label={`${label} to`} placeholder="To" step={step} v={b[1]} on={(n) => set({ [b[0]]: n })} /></div>{hint && <small>{hint}</small>}</div>
);

/** Click once to include, twice to exclude, three times to clear. */
function Tri({ options, yes, no, on, name = (x) => x }: { options: string[]; yes: string[]; no: string[]; on: (yes: string[], no: string[]) => void; name?: (x: string) => string }) {
  return <div className="chips">{options.map((o) => {
    const st = yes.includes(o) ? 'in' : no.includes(o) ? 'out' : '';
    const click = () => st === 'in' ? on(yes.filter((x) => x !== o), [...no, o]) : st === 'out' ? on(yes, no.filter((x) => x !== o)) : on([...yes, o], no);
    return <button type="button" key={o} className={`chip ${st}`} aria-label={`${name(o)}: ${st === 'in' ? 'included' : st === 'out' ? 'excluded' : 'any'}`} onClick={click}>{name(o)}</button>;
  })}</div>;
}
function Pick({ label, options, yes, no, on, name }: { label: string; options: string[]; yes: string[]; no: string[]; on: (yes: string[], no: string[]) => void; name: (x: string) => string }) {
  const chosen = [...yes, ...no];
  return <div className="field">{label}
    <select aria-label={`Add: ${label}`} value="" onChange={(e) => on([...yes, e.target.value], no)}><option value="">Any. Choose to narrow…</option>{options.filter((o) => !chosen.includes(o)).map((o) => [o, name(o)] as const).sort((a, b) => a[1].localeCompare(b[1])).map(([o, n]) => <option key={o} value={o}>{n}</option>)}</select>
    {chosen.length > 0 && <Tri options={chosen} yes={yes} no={no} on={on} name={name} />}
  </div>;
}
export const SORTS: [string, string][] = [['trend', 'Trending now'], ['weighted', 'Best rated'], ['votes', 'Most voted'], ['rating', 'Raw rating'], ['year', 'Newest'], ['runtime', 'Longest'], ['title', 'Title'], ['random', 'Random'], ['streaming', 'Most popular on the service']];

const PLACE = 'curatarr.country';
/** The country chosen last, or a guess from the browser's language. */
const home = () => { try { return localStorage.getItem(PLACE) ?? new Intl.Locale(navigator.language).maximize().region ?? 'US'; } catch { return 'US'; } };
const remember = (c: string) => { try { localStorage.setItem(PLACE, c); } catch { /* private window */ } };
const useStreaming = (r: Rules, enabled = true) => { const country = r.serviceCountry || home(); return useQuery({ queryKey: ['streaming', country], queryFn: () => api<{ ready: boolean; countries: string[]; services: { id: number; name: string }[] }>(`streaming?country=${country}`), staleTime: 36e5, enabled }); };
function Streaming({ r, set }: { r: Rules; set: Set }) {
  const country = r.serviceCountry || home(), q = useStreaming(r);
  const d = q.data, nameOf = (id: number) => d?.services.find((s) => s.id === id)?.name ?? (d ? 'Not in this country' : '…');
  // The service's own order is what people expect here, unless they picked another one.
  const choose = (services: number[]) => set({ services, serviceCountry: services.length ? country : r.serviceCountry, ...(services.length && !r.services.length && r.sort === 'trend' ? { sort: 'streaming' } : !services.length && r.sort === 'streaming' ? { sort: 'trend' } : {}) });
  if (d && !d.ready && !r.services.length) return <div className="field">Streaming on<small>Needs a TMDB key, which an administrator can add in Settings, Services.</small></div>;
  return <div className="field">Streaming on
    <div className="two"><select aria-label="Add a streaming service" value="" disabled={!d?.services.length} onChange={(e) => choose([...r.services, Number(e.target.value)])}><option value="">{q.isPending ? 'Loading…' : 'Any. Choose to narrow…'}</option>{d?.services.filter((s) => !r.services.includes(s.id)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      <select aria-label="Country for streaming services" value={country} onChange={(e) => { remember(e.target.value); set({ serviceCountry: e.target.value }); }}>{[...new Set([country, ...(d?.countries ?? [])])].map((c) => [c, countryName(c)] as const).sort((a, b) => a[1].localeCompare(b[1])).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></div>
    {r.services.length > 0 && <div className="chips">{r.services.map((id) => <button type="button" key={id} className="chip in" aria-label={`Remove ${nameOf(id)}`} onClick={() => choose(r.services.filter((x) => x !== id))}>{nameOf(id)} ×</button>)}</div>}
    {q.isError ? <small className="bad">{(q.error as Error).message}</small> : <small>The 500 most popular titles on each service, updated daily. Streaming data from <a href="https://www.justwatch.com" target="_blank" rel="noreferrer">JustWatch</a>.</small>}
  </div>;
}

function AgeRating({ r, set }: { r: Rules; set: Set }) {
  const country = r.certCountry || home();
  const q = useQuery({ queryKey: ['age-ratings', r.kind, country], queryFn: () => api<{ countries: string[]; ratings: string[] }>(`age-ratings?kind=${r.kind}&country=${country}`), staleTime: 6e5 });
  const d = q.data, shown = [...new Set([...(d?.ratings ?? []), ...r.certs])];
  if (d && !d.countries.length && !r.certs.length) return <div className="field">Age rating<small>Comes from TMDB, and shows up here once it has been collected.</small></div>;
  return <div className="field">Age rating
    <select aria-label="Country for age ratings" value={country} onChange={(e) => { remember(e.target.value); set({ certCountry: e.target.value, certs: [] }); }}>{[...new Set([country, ...(d?.countries ?? [])])].map((c) => [c, countryName(c)] as const).sort((a, b) => a[1].localeCompare(b[1])).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>
    {shown.length > 0 ? <div className="chips">{shown.map((x) => <button type="button" key={x} className={`chip ${r.certs.includes(x) ? 'in' : ''}`} aria-pressed={r.certs.includes(x)} onClick={() => set({ certCountry: country, certs: r.certs.includes(x) ? r.certs.filter((y) => y !== x) : [...r.certs, x] })}>{x}</button>)}</div> : d && <small>No age ratings for this country.</small>}
  </div>;
}
/** Search and pick. What is chosen can be clicked once to exclude it, and again to drop it. */
function TagPick({ type, r, set }: { type: TagType; r: Rules; set: Set }) {
  const mine = (xs: Tagged[]) => xs.filter((x) => x.type === type), rest = (xs: Tagged[]) => xs.filter((x) => x.type !== type);
  const chosen = [...mine(r.tags), ...mine(r.tagsNone)], ids = (xs: Tagged[]) => mine(xs).map((x) => String(x.id));
  const back = (keys: string[]) => keys.map((k) => chosen.find((x) => String(x.id) === k)!);
  return <div className="field">{TAG_LABELS[type]}
    <TagSearch type={type} taken={chosen.map((x) => x.id)} onPick={(x) => set({ tags: [...r.tags, { ...x, type }] })} />
    {chosen.length > 0 && <Tri options={chosen.map((x) => String(x.id))} yes={ids(r.tags)} no={ids(r.tagsNone)} name={(k) => chosen.find((x) => String(x.id) === k)?.name ?? k} on={(y, n) => set({ tags: [...rest(r.tags), ...back(y)], tagsNone: [...rest(r.tagsNone), ...back(n)] })} />}
  </div>;
}

type Part = 'genre' | 'release' | 'rating' | 'streaming' | 'people' | 'keyword' | 'place' | 'mine' | 'lists' | 'advanced';
/** One filter in force: where it is set, how it reads, and what removes it. */
interface Applied { part: Part; text: string; clear: Partial<Rules> }
const span = (a: number | null | undefined, b: number | null | undefined, f: (n: number) => string = String) => (a != null && b != null ? (a === b ? f(a) : `${f(a)}–${f(b)}`) : a != null ? `${f(a)} or more` : `up to ${f(b!)}`);
const TAG_TEXT: Record<TagType, (n: string) => string> = { keyword: (n) => n, cast: (n) => `With ${n}`, director: (n) => `By ${n}`, studio: (n) => `From ${n}`, franchise: (n) => n };
function appliedTo(r: Rules, listName: (id: number) => string, serviceName: (id: number) => string): Applied[] {
  const out: Applied[] = [], add = (part: Part, text: string, clear: Partial<Rules>) => out.push({ part, text, clear });
  /** One entry for each value of a list, so that each can go by itself. */
  const each = <K extends keyof Rules>(part: Part, k: K, name: (x: any) => string, also: Partial<Rules> = {}) => { for (const x of r[k] as unknown[]) add(part, name(x), { [k]: (r[k] as unknown[]).filter((y) => y !== x), ...also } as Partial<Rules>); };
  each('genre', 'genresAny', (x) => x); each('genre', 'genresNone', (x) => `Not ${x}`);
  if (r.genresAll.length > 1) add('genre', 'Every chosen genre', { genresAll: [] });
  each('genre', 'types', (x) => TYPES[r.kind].find(([v]) => v === x)?.[1] ?? x);
  if (r.yearMin != null || r.yearMax != null) add('release', r.yearMin != null && r.yearMax != null ? span(r.yearMin, r.yearMax) : r.yearMin != null ? `${r.yearMin} or newer` : `${r.yearMax} or older`, { yearMin: null, yearMax: null });
  if (r.lastYears != null) add('release', r.lastYears ? `Last ${r.lastYears} years` : 'This year', { lastYears: null });
  if (r.runtimeMin != null || r.runtimeMax != null) add('release', `${span(r.runtimeMin, r.runtimeMax)} min`, { runtimeMin: null, runtimeMax: null });
  if (r.ended != null) add('release', r.ended ? 'Ended' : 'Still running', { ended: null });
  if (r.ratingMin || r.ratingMax != null) add('rating', `Rated ${span(r.ratingMin || null, r.ratingMax)}`, { ratingMin: null, ratingMax: null });
  if (r.votesMin != null || r.votesMax != null) add('rating', `${span(r.votesMin, r.votesMax, num)} votes`, { votesMin: null, votesMax: null });
  if (r.certs.length) add('rating', r.certs.join(', '), { certs: [] });
  for (const id of r.services) { const services = r.services.filter((x) => x !== id); add('streaming', `On ${serviceName(id)}`, { services, ...(!services.length && r.sort === 'streaming' ? { sort: 'trend' } : {}) }); }
  for (const k of ['tags', 'tagsNone'] as const) for (const x of r[k]) add(x.type === 'keyword' ? 'keyword' : 'people', k === 'tags' ? TAG_TEXT[x.type](x.name) : `Not ${x.name}`, { [k]: r[k].filter((y) => y !== x) });
  if (r.titleHas) add('keyword', `Title has \u201c${r.titleHas}\u201d`, { titleHas: null });
  if (r.titleNot) add('keyword', `Title without \u201c${r.titleNot}\u201d`, { titleNot: null });
  each('place', 'languages', languageName); each('place', 'languagesNone', (x) => `Not ${languageName(x)}`); each('place', 'countries', countryName); each('place', 'countriesNone', (x) => `Not ${countryName(x)}`);
  for (const [k, text] of [['hideWatched', 'Not watched'], ['hideDropped', 'Not dropped'], ['hideWatchlisted', 'Not on watchlist'], ['onlyWatchlisted', 'On watchlist'], ['hideInLibrary', 'Not in Sonarr or Radarr'], ['needsId', `Has a ${r.kind === 'movie' ? 'TMDB' : 'TVDB'} ID`]] as const) if (r[k]) add('mine', text, { [k]: false });
  each('lists', 'fromLists', (x) => `In ${listName(x)}`); each('lists', 'notInLists', (x) => `Not in ${listName(x)}`);
  if (r.inLists.length > 1) add('lists', 'In every chosen list', { inLists: [] });
  if (r.advanced?.rules.length) add('advanced', 'Advanced rules', { advanced: null });
  return out;
}

/** A button that opens one filter below itself. Escape, or moving on, closes it. */
function Quick({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false), [right, setRight] = useState(false);
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('focusin', away);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('focusin', away); };
  }, [open]);
  return <div className="quick-filter" ref={box} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); button.current?.focus(); } }}>
    <button ref={button} type="button" className={`btn pill ${count ? 'on' : ''}`} aria-expanded={open} aria-controls={id} onClick={(e) => { setRight(e.currentTarget.getBoundingClientRect().left + 376 > document.documentElement.clientWidth); setOpen(!open); }}>{label}{count > 0 && <span className="count" aria-label={`${count} chosen`}>{count}</span>}<ChevronDown size={15} aria-hidden /></button>
    {open && <div id={id} className={`pop ${right ? 'right' : ''}`} role="group" aria-label={label}>{children}</div>}
  </div>;
}
/** Folded unless it holds something, so the panel starts as a short list of names. */
function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const [start] = useState(count > 0);
  return <details className="fold" open={start}><summary>{title}{count > 0 && <span className="count" aria-label={`${count} chosen`}>{count}</span>}<ChevronDown size={16} aria-hidden /></summary><div className="stack">{children}</div></details>;
}

/**
 * The filters above the results: the common ones as buttons, everything in force as chips, and the full set in a panel at the side.
 * People lose track in rows of more than six to eight filters, and need to see at all times what is applied.
 */
export function Filters({ rules: r, set, selfId, extra, open, setOpen, children }: { rules: Rules; set: Set; selfId?: number; extra?: ReactNode; open: boolean; setOpen: (v: boolean) => void; children: ReactNode }) {
  const facets = useQuery({ queryKey: ['facets'], queryFn: () => api<{ genres: string[]; languages: string[]; countries: string[] }>('facets'), staleTime: 36e5 }).data ?? { genres: [], languages: [], countries: [] };
  const lists = (useLists().data ?? []).filter((l) => l.kind === r.kind && l.id !== selfId);
  const listName = (id: string | number) => lists.find((l) => String(l.id) === String(id))?.name ?? 'A deleted list';
  const services = useStreaming(r, r.services.length > 0).data?.services;
  const applied = appliedTo(r, listName, (id) => services?.find((x) => x.id === id)?.name ?? 'a streaming service');
  const of = (...parts: Part[]) => applied.filter((x) => parts.includes(x.part)).length;
  const s = (x: number[]) => x.map(String), n = (x: string[]) => x.map(Number);
  const toggle = useRef<HTMLButtonElement>(null), panel = useRef<HTMLElement>(null), opened = useRef(open);
  const phone = open && matchMedia('(max-width: 900px)').matches;
  useEffect(() => {
    if (open === opened.current) return;
    opened.current = open;
    (open ? panel.current : toggle.current)?.focus({ preventScroll: !phone });
  }, [open]);
  useEffect(() => { if (!phone) return; document.documentElement.style.overflow = 'hidden'; return () => { document.documentElement.style.overflow = ''; }; }, [phone]);

  const genres = <><div className="field">Genres<Tri options={facets.genres} yes={r.genresAny} no={r.genresNone} on={(genresAny, genresNone) => set({ genresAny, genresNone })} /><small>Click once to include, again to exclude.</small></div>
    {r.genresAny.length > 1 && <Check_ label="Must have every chosen genre" value={r.genresAll.length > 0} onChange={(v) => set({ genresAll: v ? r.genresAny : [] })} />}</>;
  const years = <><Range label="Year" a={['yearMin', r.yearMin]} b={['yearMax', r.yearMax]} set={set} /><Field label="Or the last few years"><Num label="Years" placeholder="For example 2" v={r.lastYears} on={(v) => set({ lastYears: v })} /></Field></>;
  const ratings = <><Range label="IMDb rating" step={0.1} a={['ratingMin', r.ratingMin]} b={['ratingMax', r.ratingMax]} set={set} /><Range label="IMDb votes" step={100} a={['votesMin', r.votesMin]} b={['votesMax', r.votesMax]} set={set} /></>;
  const people = <><TagPick type="cast" r={r} set={set} /><TagPick type="director" r={r} set={set} /></>;
  const keywords = <TagPick type="keyword" r={r} set={set} />;
  return <>
    <div className="filter-bar" role="group" aria-label="Filters">
      <button ref={toggle} type="button" className={`btn pill ${open ? 'on' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}><SlidersHorizontal size={16} aria-hidden />All filters</button>
      <Quick label="Genre" count={applied.filter((x) => x.part === 'genre' && !('types' in x.clear)).length}>{genres}</Quick>
      <Quick label="Year" count={applied.filter((x) => 'yearMin' in x.clear || 'lastYears' in x.clear).length}>{years}</Quick>
      <Quick label="Rating" count={applied.filter((x) => 'ratingMin' in x.clear || 'votesMin' in x.clear).length}>{ratings}</Quick>
      <Quick label="Streaming" count={of('streaming')}><Streaming r={r} set={set} /></Quick>
      <Quick label="Cast and crew" count={[...r.tags, ...r.tagsNone].filter((x) => x.type === 'cast' || x.type === 'director').length}>{people}</Quick>
      <Quick label="Keyword" count={[...r.tags, ...r.tagsNone].filter((x) => x.type === 'keyword').length}>{keywords}</Quick>
      <div className="sorting">{extra}<label>Sort by<select value={r.sort} onChange={(e) => set({ sort: e.target.value })}>{SORTS.filter(([v]) => v !== 'streaming' || r.services.length > 0).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label></div>
    </div>
    {applied.length > 0 && <div className="applied" role="group" aria-label="Filters in use">{applied.map((x) => <button type="button" key={x.part + x.text} className="chip" aria-label={`Remove filter: ${x.text}`} onClick={() => set(x.clear)}>{x.text}<X size={13} aria-hidden /></button>)}
      <button type="button" className="btn quiet clear" onClick={() => set({ ...emptyRules(r.kind), advanced: null, yearMin: null, yearMax: null, lastYears: null, ratingMin: null, ratingMax: null, votesMin: null, votesMax: null, runtimeMin: null, runtimeMax: null, ended: null, titleHas: null, titleNot: null, limit: r.limit, sort: r.sort === 'streaming' ? 'trend' : r.sort })}>Clear all</button></div>}
    <div className={open ? 'filtered' : ''}>
      {open && <aside ref={panel} className="filter-panel" tabIndex={-1} aria-label="All filters" onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
        <div className="row between"><h2>All filters</h2><button type="button" className="btn quiet icon" aria-label="Close filters" onClick={() => setOpen(false)}><X size={18} /></button></div>
        <div className="folds">
          <Section title="Genre and format" count={of('genre')}>{genres}<div className="field">Format<div className="chips">{TYPES[r.kind].map(([v, l]) => <button type="button" key={v} className={`chip ${r.types.includes(v) ? 'in' : ''}`} aria-pressed={r.types.includes(v)} onClick={() => set({ types: r.types.includes(v) ? r.types.filter((x) => x !== v) : [...r.types, v] })}>{l}</button>)}</div></div></Section>
          <Section title="Year and length" count={of('release')}>{years}<Range label="Runtime in minutes" a={['runtimeMin', r.runtimeMin]} b={['runtimeMax', r.runtimeMax]} set={set} />
            {r.kind === 'show' && <Field label="Status"><select value={r.ended == null ? '' : String(r.ended)} onChange={(e) => set({ ended: e.target.value === '' ? null : e.target.value === 'true' })}><option value="">Any</option><option value="false">Still running</option><option value="true">Ended</option></select></Field>}</Section>
          <Section title="Ratings" count={of('rating')}>{ratings}<AgeRating r={r} set={set} /></Section>
          <Section title="Streaming" count={of('streaming')}><Streaming r={r} set={set} /></Section>
          <Section title={r.kind === 'movie' ? 'People, studio and franchise' : 'People and network'} count={of('people')}>{people}<TagPick type="studio" r={r} set={set} />{r.kind === 'movie' && <TagPick type="franchise" r={r} set={set} />}</Section>
          <Section title="Keywords and title" count={of('keyword')}>{keywords}<Field label="Title contains"><input value={r.titleHas ?? ''} onChange={(e) => set({ titleHas: e.target.value || null })} /></Field><Field label="Title does not contain"><input value={r.titleNot ?? ''} onChange={(e) => set({ titleNot: e.target.value || null })} /></Field></Section>
          <Section title="Language and country" count={of('place')}><Pick label="Language" options={facets.languages} yes={r.languages} no={r.languagesNone} on={(languages, languagesNone) => set({ languages, languagesNone })} name={languageName} /><Pick label="Country" options={facets.countries} yes={r.countries} no={r.countriesNone} on={(countries, countriesNone) => set({ countries, countriesNone })} name={countryName} /></Section>
          <Section title="My titles" count={of('mine')}>
            <Check_ label="Leave out what I have watched" value={r.hideWatched} onChange={(hideWatched) => set({ hideWatched })} /><Check_ label="Leave out what I dropped" value={r.hideDropped} onChange={(hideDropped) => set({ hideDropped })} />
            <Check_ label="Leave out my watchlist" value={r.hideWatchlisted} onChange={(v) => set({ hideWatchlisted: v, ...(v ? { onlyWatchlisted: false } : {}) })} /><Check_ label="Only my watchlist" value={r.onlyWatchlisted} onChange={(v) => set({ onlyWatchlisted: v, ...(v ? { hideWatchlisted: false } : {}) })} />
            <Check_ label="Leave out what is in Sonarr or Radarr" hint="Keep this off if Radarr or Sonarr removes titles that leave a list." value={r.hideInLibrary} onChange={(hideInLibrary) => set({ hideInLibrary })} />
            <Check_ label={`Only titles with a ${r.kind === 'movie' ? 'TMDB' : 'TVDB'} ID`} hint={`${r.kind === 'movie' ? 'Radarr' : 'Sonarr'} finds others less reliably.`} value={r.needsId} onChange={(needsId) => set({ needsId })} /></Section>
          <Section title="Other lists" count={of('lists')}>{lists.length > 0 ? <><Pick label="In any of these lists" options={lists.map((l) => String(l.id))} yes={s(r.fromLists)} no={s(r.notInLists)} on={(y, x) => set({ fromLists: n(y), notInLists: n(x) })} name={listName} />{r.fromLists.length > 1 && <Check_ label="Must be in every chosen list" value={r.inLists.length > 0} onChange={(v) => set({ inLists: v ? r.fromLists : [] })} />}</> : <p className="soft small">Other lists of this kind show up here once you have some.</p>}</Section>
          <Section title="Advanced rules" count={of('advanced')}>{r.advanced ? <><p className="small soft">These apply on top of the other filters.</p><GroupEditor group={r.advanced} set={(advanced) => set({ advanced })} kind={r.kind} facets={facets} lists={lists} remove={() => set({ advanced: null })} /></>
            : <><p className="small soft">For “this and that, or something else”. For example: French comedies, or anything rated 8.5 and up.</p><div><button type="button" className="btn" onClick={() => set({ advanced: { match: 'any', rules: [{ field: 'genre', op: 'any', value: [] }, { field: 'rating', op: 'gte', value: 8.5 }] } })}>Add advanced rules</button></div></>}</Section>
        </div>
        <button type="button" className="btn main done" onClick={() => setOpen(false)}>Show results</button>
      </aside>}
      <div className="results" inert={phone}>{children}</div>
    </div>
  </>;
}
/** "Every" boxes copy the chosen values, so they have to follow later changes to them. */
export const merge = (r: Rules, p: Partial<Rules>): Rules => {
  const n = { ...r, ...p };
  if (p.genresAny && r.genresAll.length) n.genresAll = p.genresAny.length > 1 ? p.genresAny : [];
  if (p.fromLists && r.inLists.length) n.inLists = p.fromLists.length > 1 ? p.fromLists : [];
  return n;
};
export const forServer = (r: Rules): Rules => ({ ...r, advanced: r.advanced ? finished(r.advanced) : null });
export const switchKind = (r: Rules, kind: Kind): Rules => ({ ...r, kind, types: [], ended: null, certs: [], tags: r.tags.filter((x) => x.type !== 'franchise'), tagsNone: r.tagsNone.filter((x) => x.type !== 'franchise'), fromLists: [], inLists: [], notInLists: [], advanced: r.advanced ? forKind(r.advanced, kind) : null });
