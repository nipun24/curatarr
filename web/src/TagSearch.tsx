import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useId, useState, type KeyboardEvent } from 'react';
import { api, compact, type Tag, type TagType } from './api.ts';
import { useDebounced } from './ui.tsx';

export const TAG_LABELS: Record<TagType, string> = { keyword: 'Keyword', cast: 'Actor', director: 'Director or creator', studio: 'Studio or network', franchise: 'Franchise' };
const EXAMPLE: Record<TagType, string> = { keyword: 'For example: heist', cast: 'Search a name', director: 'Search a name', studio: 'For example: A24', franchise: 'For example: James Bond' };

interface Item<I> { id: I; name: string; note?: string }
/** A search box with suggestions. Follows the ARIA combobox pattern: arrows move, Enter picks, Escape closes. */
export function Combo<I extends string | number>({ label, placeholder, name, load, taken, onPick, empty }: { label: string; placeholder: string; name: unknown[]; load: (term: string) => Promise<{ items: Item<I>[]; collecting?: boolean }>; taken: I[]; onPick: (x: Item<I>) => void; empty: string }) {
  const id = useId(), [q, setQ] = useState(''), [open, setOpen] = useState(false), [at, setAt] = useState(-1);
  const term = useDebounced(q.trim(), 150);
  const found = useQuery({ queryKey: [...name, term], queryFn: () => load(term), enabled: open, placeholderData: keepPreviousData, staleTime: 60_000 });
  const items = (found.data?.items ?? []).filter((x) => !taken.includes(x.id)), active = items[at];
  const pick = (x: Item<I>) => { onPick(x); setQ(''); setAt(-1); };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); if (items.length) { const n = (at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + items.length) % items.length; setAt(n); document.getElementById(`${id}-${n}`)?.scrollIntoView({ block: 'nearest' }); } }
    else if (e.key === 'Enter') { e.preventDefault(); if (open && (active ?? (q.trim() && items[0]))) pick((active ?? items[0])!); }
    else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); setAt(-1); }
  };
  return <div className="combo">
    <input type="text" role="combobox" aria-label={label} aria-expanded={open} aria-controls={id} aria-autocomplete="list" aria-activedescendant={open && active ? `${id}-${at}` : undefined} autoComplete="off" placeholder={placeholder} value={q}
      onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(-1); }} onFocus={() => setOpen(true)} onBlur={() => { setOpen(false); setAt(-1); }} onClick={() => setOpen(true)} onKeyDown={key} />
    {open && found.data && <div className="options"><ul role="listbox" id={id} aria-label={label}>{items.map((x, i) => <li key={x.id} id={`${id}-${i}`} role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(x)}><span>{x.name}</span><span className="soft num">{x.note}</span></li>)}</ul>
      {(!items.length || found.data.collecting) && <p className="small soft">{!items.length && (term ? 'Nothing by that name. ' : 'Nothing here yet. ')}{found.data.collecting && 'Still being collected from TMDB, most popular titles first.'}{!items.length && !found.data.collecting && !term && empty}</p>}</div>}
  </div>;
}
export const TagSearch = ({ type, taken, onPick }: { type: TagType; taken: number[]; onPick: (t: Tag) => void }) => <Combo label={TAG_LABELS[type]} placeholder={EXAMPLE[type]} name={['tags', type]} taken={taken} onPick={(x) => onPick({ id: x.id, name: x.name })}
  empty="These come from TMDB, once it has a key in Settings." load={async (q) => { const r = await api<{ items: (Tag & { uses: number })[]; collecting: boolean }>(`tags?${new URLSearchParams({ type, q })}`); return { ...r, items: r.items.map((x) => ({ ...x, note: compact(x.uses) })) }; }} />;
