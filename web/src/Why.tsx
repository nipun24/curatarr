import { useQuery } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { num, post, type Reason, type Rules } from './api.ts';
import { SORTS } from './RuleEditor.tsx';
import { Dialog, Load } from './ui.tsx';

const Row = ({ r }: { r: Reason }) => 'parts' in r
  ? <li><div className="why"><Mark ok={r.ok} /><span>{r.match === 'all' ? 'All of these' : 'Any of these'}</span></div><ul>{r.parts.map((p, i) => <Row key={i} r={p} />)}</ul></li>
  : <li className="why"><Mark ok={r.ok} /><span>{r.text}{r.actual !== null && <span className="soft"> ({r.actual})</span>}</span></li>;
const Mark = ({ ok }: { ok: boolean }) => <span className={`mark ${ok ? 'ok' : ''}`} role="img" aria-label={ok ? 'Fits' : 'Does not fit'}>{ok ? <Check size={14} strokeWidth={3} /> : <X size={14} strokeWidth={3} />}</span>;

/** Explains one title against a saved list, or against rules that are still being edited. */
export function Why({ titleId, listId, rules, onClose }: { titleId: number; listId?: number; rules?: Rules; onClose: () => void }) {
  const q = useQuery({ queryKey: ['why', titleId, listId, rules], queryFn: () => post<{ title: string; fits: boolean; reasons: Reason[]; sort: string; limit: number; position: number | null }>('lists/explain', { titleId, listId, rules }) });
  return <Dialog title={q.data ? `Why ${q.data.title}?` : 'Why is this here?'} onClose={onClose}><Load q={q}>{(d) => <div className="stack">
    <p className="soft">{d.fits ? 'It fits every rule.' : 'It no longer fits every rule, so it leaves the list at the next refresh.'}</p>
    <ul className="reasons">{d.reasons.map((r, i) => <Row key={i} r={r} />)}</ul>
    {d.position !== null && <p className="small soft">Number {num(d.position)} in the list, ordered by “{SORTS.find(([v]) => v === d.sort)?.[1] ?? d.sort}”. The list keeps the first {num(d.limit)}.</p>}
  </div>}</Load></Dialog>;
}
