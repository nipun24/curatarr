import { Plus, X } from 'lucide-react';
import { countryName, languageName, type Condition, type Group, type Kind, type List, type Tag, type TagType } from './api.ts';
import { TAG_LABELS, TagSearch } from './TagSearch.tsx';

type Facets = { genres: string[]; languages: string[]; countries: string[] };
type Field = Condition['field'];
const FIELDS: [Field, string, Kind?][] = [
  ['genre', 'Genre'], ['rating', 'IMDb rating'], ['votes', 'IMDb votes'], ['year', 'Year'], ['language', 'Language'], ['country', 'Country'], ['runtime', 'Runtime (minutes)'], ['keyword', 'Keyword'], ['cast', 'Actor'], ['director', 'Director or creator'], ['studio', 'Studio or network'], ['franchise', 'Franchise', 'movie'], ['title', 'Title'], ['type', 'Format'], ['ended', 'Show has ended', 'show'],
  ['watched', 'Watched by me'], ['plays', 'Times watched'], ['lastWatched', 'Last watched'], ['myRating', 'My rating'], ['watchlist', 'On my watchlist'], ['dropped', 'Dropped by me'], ['library', 'In Sonarr or Radarr'], ['list', 'Another list'],
];
export const TYPES: Record<Kind, [string, string][]> = { movie: [['movie', 'Films'], ['tvMovie', 'TV movies'], ['video', 'Straight to video'], ['tvSpecial', 'Specials'], ['short', 'Shorts']], show: [['tvSeries', 'Series'], ['tvMiniSeries', 'Mini-series']] };
const OPS: Partial<Record<Field, [string, string][]>> = {
  ...Object.fromEntries(['rating', 'votes', 'year', 'runtime', 'plays', 'myRating'].map((f) => [f, [['gte', 'at least'], ['lte', 'at most'], ['eq', 'exactly']]])),
  ...Object.fromEntries(['genre', 'language', 'country'].map((f) => [f, [['any', 'is any of'], ['all', 'is all of'], ['none', 'is none of']]])),
  ...Object.fromEntries(Object.keys(TAG_LABELS).map((f) => [f, [['any', 'is any of'], ['all', 'is all of'], ['none', 'is none of']]])),
  type: [['any', 'is any of'], ['none', 'is none of']], title: [['has', 'contains'], ['not', 'does not contain']], lastWatched: [['within', 'in the past'], ['before', 'more than']], list: [['in', 'contains it'], ['not', 'does not contain it']],
};
const START: Record<Field, Condition> = {
  genre: { field: 'genre', op: 'any', value: [] }, language: { field: 'language', op: 'any', value: [] }, country: { field: 'country', op: 'any', value: [] }, type: { field: 'type', op: 'any', value: [] },
  keyword: { field: 'keyword', op: 'any', value: [] }, cast: { field: 'cast', op: 'any', value: [] }, director: { field: 'director', op: 'any', value: [] }, studio: { field: 'studio', op: 'any', value: [] }, franchise: { field: 'franchise', op: 'any', value: [] },
  rating: { field: 'rating', op: 'gte', value: 7 }, votes: { field: 'votes', op: 'gte', value: 1000 }, year: { field: 'year', op: 'gte', value: 2000 }, runtime: { field: 'runtime', op: 'lte', value: 120 }, myRating: { field: 'myRating', op: 'gte', value: 8 }, plays: { field: 'plays', op: 'gte', value: 2 },
  title: { field: 'title', op: 'has', value: '' }, lastWatched: { field: 'lastWatched', op: 'before', value: 365 }, list: { field: 'list', op: 'in', value: [] },
  watched: { field: 'watched', op: 'is', value: false }, watchlist: { field: 'watchlist', op: 'is', value: true }, dropped: { field: 'dropped', op: 'is', value: false }, library: { field: 'library', op: 'is', value: false }, ended: { field: 'ended', op: 'is', value: true },
};
const isTag = (c: Condition): c is Extract<Condition, { value: Tag[] }> => c.field in TAG_LABELS;
export const isGroup = (x: Condition | Group): x is Group => 'rules' in x;
const unfinished = (c: Condition) => (Array.isArray(c.value) ? !c.value.length : typeof c.value === 'string' ? !c.value.trim() : typeof c.value === 'number' ? !Number.isFinite(c.value) : false);
/** What can be sent to the server: conditions still missing a value are left out, so the preview keeps working while typing. */
export const finished = (g: Group): Group => ({ match: g.match, rules: g.rules.flatMap((x): (Condition | Group)[] => (isGroup(x) ? [finished(x)] : unfinished(x) ? [] : [x])) });
export const hasUnfinished = (g: Group): boolean => g.rules.some((x) => (isGroup(x) ? hasUnfinished(x) : unfinished(x)));
/** Drops conditions that only make sense for the other kind. */
export const forKind = (g: Group, kind: Kind): Group => ({ match: g.match, rules: g.rules.flatMap((x): (Condition | Group)[] => (isGroup(x) ? [forKind(x, kind)] : x.field === 'list' || x.field === 'type' || ((x.field === 'ended') === (kind === 'movie') && ['ended', 'franchise'].includes(x.field)) ? [] : [x])) });

function Values({ c, set, kind, facets, lists }: { c: Condition; set: (c: Condition) => void; kind: Kind; facets: Facets; lists: List[] }) {
  if (isTag(c)) {
    const { value } = c, change = (v: Tag[]) => set({ ...c, value: v });
    return <div className="grow stack" style={{ gap: 6, flexBasis: 190 }}>{value.length > 0 && <div className="chips">{value.map((x) => <button type="button" key={x.id} className="chip in" aria-label={`Remove ${x.name}`} onClick={() => change(value.filter((y) => y.id !== x.id))}>{x.name} ×</button>)}</div>}<TagSearch type={c.field as TagType} taken={value.map((x) => x.id)} onPick={(x) => change([...value, x])} /></div>;
  }
  if (typeof c.value === 'boolean') return <select aria-label="Yes or no" value={String(c.value)} onChange={(e) => set({ ...c, value: e.target.value === 'true' } as Condition)}><option value="true">yes</option><option value="false">no</option></select>;
  if (typeof c.value === 'string') return <input aria-label="Text" placeholder="Word or phrase" value={c.value} maxLength={100} onChange={(e) => set({ ...c, value: e.target.value } as Condition)} />;
  if (typeof c.value === 'number') {
    const rated = c.field === 'rating' || c.field === 'myRating';
    return <><input type="number" aria-label="Value" min={c.field === 'lastWatched' ? 1 : 0} max={rated ? 10 : undefined} step={c.field === 'rating' ? 0.1 : 1} value={Number.isFinite(c.value) ? c.value : ''} onChange={(e) => set({ ...c, value: e.target.value === '' ? NaN : Number(e.target.value) } as Condition)} />{c.field === 'lastWatched' && <span className="small soft">{c.op === 'within' ? 'days' : 'days ago'}</span>}</>;
  }
  const options: [string, string][] = c.field === 'genre' ? facets.genres.map((g) => [g, g]) : c.field === 'language' ? facets.languages.map((l) => [l, languageName(l)]) : c.field === 'country' ? facets.countries.map((l) => [l, countryName(l)]) : c.field === 'list' ? lists.map((l) => [String(l.id), l.name]) : TYPES[kind];
  const chosen = c.value.map(String);
  const put = (v: string[]) => set({ ...c, value: c.field === 'list' ? v.map(Number) : v } as Condition);
  const name = (v: string) => options.find(([x]) => x === v)?.[1] ?? (c.field === 'list' ? 'A deleted list' : v);
  return <div className="grow chips">{chosen.map((v) => <button type="button" key={v} className="chip in" aria-label={`Remove ${name(v)}`} onClick={() => put(chosen.filter((x) => x !== v))}>{name(v)} ×</button>)}
    <select className="add" aria-label="Add a value" value="" onChange={(e) => put([...chosen, e.target.value])}><option value="">{chosen.length ? 'Add…' : 'Choose…'}</option>{options.filter(([v]) => !chosen.includes(v)).sort((a, b) => a[1].localeCompare(b[1])).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>;
}

export function GroupEditor({ group, set, kind, facets, lists, depth = 1, remove }: { group: Group; set: (g: Group) => void; kind: Kind; facets: Facets; lists: List[]; depth?: number; remove?: () => void }) {
  const at = (i: number, x?: Condition | Group) => set({ ...group, rules: x ? group.rules.map((y, j) => (j === i ? x : y)) : group.rules.filter((_, j) => j !== i) });
  const add = (x: Condition | Group) => set({ ...group, rules: [...group.rules, x] });
  const fields = FIELDS.filter(([f, , k]) => (!k || k === kind) && (f !== 'list' || lists.length));
  return <div className="rule-group" role="group" aria-label={`Match ${group.match}`}>
    <div className="row"><span className="small soft">Match</span><select className="mini" aria-label="Match all or any" value={group.match} onChange={(e) => set({ ...group, match: e.target.value as Group['match'] })}><option value="all">all of these</option><option value="any">any of these</option></select>{remove && <button type="button" className="btn quiet icon" style={{ marginLeft: 'auto' }} aria-label="Remove group" onClick={remove}><X size={16} /></button>}</div>
    {group.rules.map((x, i) => <div key={i}>
      {i > 0 && <div className="joiner">{group.match === 'all' ? 'and' : 'or'}</div>}
      {isGroup(x) ? <GroupEditor group={x} set={(g) => at(i, g)} kind={kind} facets={facets} lists={lists} depth={depth + 1} remove={() => at(i)} />
        : <div className="rule"><select className="mini" aria-label="Field" value={x.field} onChange={(e) => at(i, START[e.target.value as Field])}>{fields.map(([f, l]) => <option key={f} value={f}>{l}</option>)}</select>
          {OPS[x.field] && <select className="mini" aria-label="Comparison" value={x.op} onChange={(e) => at(i, { ...x, op: e.target.value } as Condition)}>{OPS[x.field]!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
          <Values c={x} set={(c) => at(i, c)} kind={kind} facets={facets} lists={lists} /><button type="button" className="btn quiet icon" aria-label="Remove condition" onClick={() => at(i)}><X size={16} /></button></div>}
    </div>)}
    <div className="row"><button type="button" className="btn quiet" onClick={() => add(START.genre)}><Plus size={15} />Condition</button>{depth < 5 && <button type="button" className="btn quiet" onClick={() => add({ match: group.match === 'all' ? 'any' : 'all', rules: [START.genre] })}><Plus size={15} />Group</button>}</div>
  </div>;
}
