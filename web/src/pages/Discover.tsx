import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, emptyRules, post, type Kind, type Rules, type Title } from '../api.ts';
import { forServer, merge, RuleEditor, switchKind } from '../RuleEditor.tsx';
import { Empty, Grid, Head, Load, Seg, useDebounced, useKept } from '../ui.tsx';

export function Discover() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [open, setOpen] = useKept('discover.open', false);
  const [rules, setRules] = useKept<Rules>('discover.rules', { ...emptyRules('movie'), hideWatched: true, votesMin: 1000 });
  const nav = useNavigate();
  const term = useDebounced(q.trim(), 200), live = forServer(useDebounced(rules));
  const found = useQuery({ queryKey: ['search', term], queryFn: () => api<Title[]>(`search?${new URLSearchParams({ q: term })}`), enabled: term.length > 1, placeholderData: keepPreviousData });
  const browse = useInfiniteQuery({ queryKey: ['discover', live], queryFn: ({ pageParam }) => post<Title[]>('discover', { rules: live, page: pageParam, size: 60 }), initialPageParam: 1, getNextPageParam: (l, p) => (l.length === 60 && live.sort !== 'random' ? p.length + 1 : undefined), enabled: term.length < 2, placeholderData: keepPreviousData });
  return <>
    <Head title="Discover"><button className={`btn ${open ? 'on' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}><SlidersHorizontal size={17} />Filters</button></Head>
    <div className="row" style={{ marginBottom: 26 }}>
      <div className="grow" style={{ minWidth: 220 }}><input type="search" autoFocus aria-label="Search" placeholder="Title, or an IMDb link" value={q} onChange={(e) => { setQ(e.target.value); setParams(e.target.value ? { q: e.target.value } : {}, { replace: true }); }} /></div>
      {term.length < 2 && <Seg<Kind> label="Kind" value={rules.kind} options={[['movie', 'Movies'], ['show', 'Shows']]} onChange={(kind) => setRules(switchKind(rules, kind))} />}
    </div>
    {term.length > 1 ? <Load q={found}>{(d) => d.length ? <Grid items={d} /> : <Empty title="No matches" text="Check the spelling, or paste the title's IMDb link. Titles with fewer than 10 votes are left out of the catalogue unless they are new." />}</Load>
      : <div className={open ? 'builder' : ''}>
        {open && <div className="side"><RuleEditor rules={rules} set={(p) => setRules(merge(rules, p))} /><button className="btn" onClick={() => nav('/lists/new', { state: { rules } })}>Save as a list</button></div>}
        <Load q={browse}>{(d) => <div>{d.pages[0]!.length ? <Grid items={d.pages.flat()} /> : <Empty title="Nothing fits these filters" text="Loosen the rating, votes or year, or clear a genre." />}{browse.hasNextPage && <div className="more"><button className="btn" disabled={browse.isFetchingNextPage} onClick={() => void browse.fetchNextPage()}>Show more</button></div>}</div>}</Load>
      </div>}
  </>;
}
