import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api, countryName, languageName, type Kind, type Rules } from './api.ts';
import { finished, forKind, GroupEditor, TYPES } from './Advanced.tsx';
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
function Streaming({ r, set }: { r: Rules; set: Set }) {
  const country = r.serviceCountry || home();
  const q = useQuery({ queryKey: ['streaming', country], queryFn: () => api<{ ready: boolean; countries: string[]; services: { id: number; name: string }[] }>(`streaming?country=${country}`), staleTime: 36e5 });
  const d = q.data, nameOf = (id: number) => d?.services.find((s) => s.id === id)?.name ?? (d ? 'Not in this country' : '…');
  // The service's own order is what people expect here, unless they picked another one.
  const choose = (services: number[]) => set({ services, serviceCountry: services.length ? country : r.serviceCountry, ...(services.length && !r.services.length && r.sort === 'trend' ? { sort: 'streaming' } : !services.length && r.sort === 'streaming' ? { sort: 'trend' } : {}) });
  if (d && !d.ready && !r.services.length) return <div className="field">Streaming on<small>Needs a TMDB key, which an administrator can add in Settings, Services.</small></div>;
  return <div className="field">Streaming on
    <div className="two"><select aria-label="Add a streaming service" value="" disabled={!d?.services.length} onChange={(e) => choose([...r.services, Number(e.target.value)])}><option value="">{q.isPending ? 'Loading…' : 'Any. Choose to narrow…'}</option>{d?.services.filter((s) => !r.services.includes(s.id)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      <select aria-label="Country for streaming services" value={country} onChange={(e) => { try { localStorage.setItem(PLACE, e.target.value); } catch { /* private window */ } set({ serviceCountry: e.target.value }); }}>{[...new Set([country, ...(d?.countries ?? [])])].map((c) => [c, countryName(c)] as const).sort((a, b) => a[1].localeCompare(b[1])).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></div>
    {r.services.length > 0 && <div className="chips">{r.services.map((id) => <button type="button" key={id} className="chip in" aria-label={`Remove ${nameOf(id)}`} onClick={() => choose(r.services.filter((x) => x !== id))}>{nameOf(id)} ×</button>)}</div>}
    {q.isError ? <small className="bad">{(q.error as Error).message}</small> : <small>The 500 most popular titles on each service, updated daily. Streaming data from <a href="https://www.justwatch.com" target="_blank" rel="noreferrer">JustWatch</a>.</small>}
  </div>;
}

export function RuleEditor({ rules: r, set, selfId, extra }: { rules: Rules; set: Set; selfId?: number; extra?: ReactNode }) {
  const facets = useQuery({ queryKey: ['facets'], queryFn: () => api<{ genres: string[]; languages: string[]; countries: string[] }>('facets'), staleTime: 36e5 }).data ?? { genres: [], languages: [], countries: [] };
  const lists = (useLists().data ?? []).filter((l) => l.kind === r.kind && l.id !== selfId);
  const listName = (id: string) => lists.find((l) => String(l.id) === id)?.name ?? 'A deleted list';
  const s = (x: number[]) => x.map(String), n = (x: string[]) => x.map(Number);
  return <>
    <div className="two"><Field label="Order by"><select value={r.sort} onChange={(e) => set({ sort: e.target.value })}>{SORTS.filter(([v]) => v !== 'streaming' || r.services.length > 0).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>{extra}</div>
    <Streaming r={r} set={set} />
    <div className="field">Genres<Tri options={facets.genres} yes={r.genresAny} no={r.genresNone} on={(genresAny, genresNone) => set({ genresAny, genresNone })} /><small>Click once to include, again to exclude.</small></div>
    {r.genresAny.length > 1 && <Check_ label="Must have every chosen genre" value={r.genresAll.length > 0} onChange={(v) => set({ genresAll: v ? r.genresAny : [] })} />}
    <div className="two"><Range label="Year" a={['yearMin', r.yearMin]} b={['yearMax', r.yearMax]} set={set} /><Field label="Or the last few years"><Num label="Years" placeholder="For example 2" v={r.lastYears} on={(v) => set({ lastYears: v })} /></Field></div>
    <div className="two"><Range label="IMDb rating" step={0.1} a={['ratingMin', r.ratingMin]} b={['ratingMax', r.ratingMax]} set={set} /><Range label="Votes" step={100} a={['votesMin', r.votesMin]} b={['votesMax', r.votesMax]} set={set} /></div>
    <div className="two"><Range label="Runtime in minutes" a={['runtimeMin', r.runtimeMin]} b={['runtimeMax', r.runtimeMax]} set={set} />
      {r.kind === 'show' && <Field label="Status"><select value={r.ended == null ? '' : String(r.ended)} onChange={(e) => set({ ended: e.target.value === '' ? null : e.target.value === 'true' })}><option value="">Any</option><option value="false">Still running</option><option value="true">Ended</option></select></Field>}</div>
    <div className="two"><Pick label="Language" options={facets.languages} yes={r.languages} no={r.languagesNone} on={(languages, languagesNone) => set({ languages, languagesNone })} name={languageName} /><Pick label="Country" options={facets.countries} yes={r.countries} no={r.countriesNone} on={(countries, countriesNone) => set({ countries, countriesNone })} name={countryName} /></div>
    <div className="two"><Field label="Title contains"><input value={r.titleHas ?? ''} onChange={(e) => set({ titleHas: e.target.value || null })} /></Field><Field label="Title does not contain"><input value={r.titleNot ?? ''} onChange={(e) => set({ titleNot: e.target.value || null })} /></Field></div>
    <div className="field">Format<div className="chips">{TYPES[r.kind]!.map(([v, l]) => <button type="button" key={v} className={`chip ${r.types.includes(v) ? 'in' : ''}`} aria-pressed={r.types.includes(v)} onClick={() => set({ types: r.types.includes(v) ? r.types.filter((x) => x !== v) : [...r.types, v] })}>{l}</button>)}</div></div>
    <div className="group"><h3>Leave out</h3>
      <Check_ label="Titles I have watched" value={r.hideWatched} onChange={(hideWatched) => set({ hideWatched })} /><Check_ label="Titles I dropped" value={r.hideDropped} onChange={(hideDropped) => set({ hideDropped })} /><Check_ label="Titles on my watchlist" value={r.hideWatchlisted} onChange={(v) => set({ hideWatchlisted: v, ...(v ? { onlyWatchlisted: false } : {}) })} />
      <Check_ label="Titles already in Sonarr or Radarr" hint="Leave this off if Radarr or Sonarr removes titles that leave a list." value={r.hideInLibrary} onChange={(hideInLibrary) => set({ hideInLibrary })} />
      <Check_ label={`Titles without a ${r.kind === 'movie' ? 'TMDB' : 'TVDB'} ID`} hint={`${r.kind === 'movie' ? 'Radarr' : 'Sonarr'} finds these less reliably.`} value={r.needsId} onChange={(needsId) => set({ needsId })} /></div>
    <div className="group"><h3>Combine with lists</h3>
      <Check_ label="Only titles on my watchlist" value={r.onlyWatchlisted} onChange={(v) => set({ onlyWatchlisted: v, ...(v ? { hideWatchlisted: false } : {}) })} />
      {lists.length > 0 ? <><Pick label="In any of these lists" options={lists.map((l) => String(l.id))} yes={s(r.fromLists)} no={s(r.notInLists)} on={(y, x) => set({ fromLists: n(y), notInLists: n(x) })} name={listName} />{r.fromLists.length > 1 && <Check_ label="Must be in every chosen list" value={r.inLists.length > 0} onChange={(v) => set({ inLists: v ? r.fromLists : [] })} />}</> : <p className="soft small">Other lists of this kind show up here once you have some.</p>}</div>
    <div className="group"><h3>Advanced rules</h3>{r.advanced ? <><p className="small soft">These apply on top of the filters above.</p><GroupEditor group={r.advanced} set={(advanced) => set({ advanced })} kind={r.kind} facets={facets} lists={lists} remove={() => set({ advanced: null })} /></>
      : <><p className="small soft">For “this and that, or something else”. For example: French comedies, or anything rated 8.5 and up.</p><div><button type="button" className="btn" onClick={() => set({ advanced: { match: 'any', rules: [{ field: 'genre', op: 'any', value: [] }, { field: 'rating', op: 'gte', value: 8.5 }] } })}>Add advanced rules</button></div></>}</div>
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
export const switchKind = (r: Rules, kind: Kind): Rules => ({ ...r, kind, types: [], ended: null, fromLists: [], inLists: [], notInLists: [], advanced: r.advanced ? forKind(r.advanced, kind) : null });
