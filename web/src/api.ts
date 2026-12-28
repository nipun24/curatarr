import { QueryClient } from '@tanstack/react-query';

class ApiError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1/${path}`, {
      method, headers: body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError(0, 'Cannot reach the server. Check that Curatarr is running.'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('auth/')) void client.invalidateQueries({ queryKey: ['auth'] });
    throw new ApiError(res.status, data?.error ?? `The server answered ${res.status}`);
  }
  return data as T;
}
export const post = <T = any>(p: string, b: unknown = {}) => api<T>(p, 'POST', b);
export const put = <T = any>(p: string, b: unknown) => api<T>(p, 'PUT', b);
export const patch = <T = any>(p: string, b: unknown) => api<T>(p, 'PATCH', b);
export const del = (p: string) => api(p, 'DELETE');

export const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, gcTime: 30 * 60_000, retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500), refetchOnWindowFocus: false } },
});
/** Tracking changes touch most screens, so refresh everything that is on show. */
export const refresh = () => client.invalidateQueries({ predicate: (q) => !['auth', 'facets', 'track'].includes(q.queryKey[0] as string) });

export type Kind = 'movie' | 'show';
export interface User { id: number; username: string; displayName: string; email: string | null; role: 'admin' | 'user'; disabled: boolean; hasPassword: boolean; hasApiKey: boolean; country: string }
export interface Title {
  id: number; kind: Kind; type: string; title: string; originalTitle: string | null; year: number | null; endYear: number | null; runtime: number | null; genres: string[];
  rating: number | null; votes: number; trend: number; watched: boolean; watchlist: boolean; dropped: boolean; myRating: number | null; library: 'available' | 'missing' | null;
}
export interface Episode { id: number; season: number; number: number; name: string | null; overview: string | null; runtime: number | null; airDate: string | null; aired: boolean; watchedAt?: string | null }
export type TagType = 'keyword' | 'cast' | 'director' | 'studio' | 'franchise';
/** TMDB's number for a keyword, person, studio or franchise, with its name. */
export interface Tag { id: number; name: string }
/** A popular list, or a streaming service in one country. */
export interface Chart { key: string; name: string }
export type Tagged = Tag & { type: TagType };
export type Condition =
  | { field: TagType; op: 'any' | 'all' | 'none'; value: Tag[] }
  | { field: 'year' | 'rating' | 'votes' | 'runtime' | 'myRating' | 'plays'; op: 'gte' | 'lte' | 'eq'; value: number } | { field: 'genre' | 'language' | 'country' | 'type'; op: 'any' | 'all' | 'none'; value: string[] }
  | { field: 'title'; op: 'has' | 'not'; value: string } | { field: 'watched' | 'watchlist' | 'dropped' | 'library' | 'ended'; op: 'is'; value: boolean } | { field: 'lastWatched'; op: 'within' | 'before'; value: number } | { field: 'list'; op: 'in' | 'not'; value: number[] };
export interface Group { match: 'all' | 'any'; rules: (Condition | Group)[] }
export type Reason = { text: string; ok: boolean; actual: string | null } | { match: 'all' | 'any'; ok: boolean; parts: Reason[] };
export interface Rules {
  kind: Kind; types: string[]; genresAny: string[]; genresAll: string[]; genresNone: string[]; languages: string[]; languagesNone: string[]; countries: string[]; countriesNone: string[];
  yearMin?: number | null; yearMax?: number | null; lastYears?: number | null; ratingMin?: number | null; ratingMax?: number | null; votesMin?: number | null; votesMax?: number | null; runtimeMin?: number | null; runtimeMax?: number | null;
  ended?: boolean | null; titleHas?: string | null; titleNot?: string | null; fromLists: number[]; inLists: number[]; notInLists: number[]; charts: Chart[];
  tags: Tagged[]; tagsNone: Tagged[]; certs: string[]; certCountry: string;
  hideWatched: boolean; hideDropped: boolean; hideInLibrary: boolean; hideWatchlisted: boolean; onlyWatchlisted: boolean; needsId: boolean; advanced?: Group | null; sort: string; ascending: boolean; limit: number;
}
export interface List {
  id: number; name: string; description: string; mode: 'smart' | 'static' | 'remote'; kind: Kind; shared: boolean; mine: boolean; owner?: string; items: number; refreshedAt: string | null; error: string | null;
  rules?: Rules | null; url?: string | null; feedToken?: string; preview?: { id: number; title: string }[]; targets?: any;
}
export interface Job { id: number; type: string; status: 'queued' | 'running' | 'done' | 'failed'; message: string | null; progress: number | null; error: string | null; result: any; createdAt: string; finishedAt: string | null }

export const emptyRules = (kind: Kind): Rules => ({
  kind, types: [], genresAny: [], genresAll: [], genresNone: [], languages: [], languagesNone: [], countries: [], countriesNone: [], fromLists: [], inLists: [], notInLists: [], charts: [], tags: [], tagsNone: [], certs: [], certCountry: '',
  hideWatched: false, hideDropped: false, hideInLibrary: false, hideWatchlisted: false, onlyWatchlisted: false, needsId: false, sort: 'trend', ascending: false, limit: 100,
});

const dt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, o);
/** A bare date means that day wherever you are. Read as UTC, it would show as the day before in the Americas. */
export const readDate = (s: string) => new Date(s.length === 10 ? `${s}T00:00` : s);
export const fmtDate = (s: string) => dt({ day: 'numeric', month: 'short', year: 'numeric' }).format(readDate(s));
export const fmtDay = (s: string) => {
  const d = readDate(s), t = new Date();
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()) / 864e5);
  return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : dt({ weekday: 'short', day: 'numeric', month: 'short' }).format(d);
};
export const fmtAgo = (s: string | null) => {
  if (!s) return 'never';
  const m = Math.round((Date.now() - Date.parse(s)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : m < 43200 ? `${Math.round(m / 1440)} d ago` : fmtDate(s);
};
// Counts read the same for everyone: 1.2M and 1,234,567, not lakh and crore in some languages. Dates still follow the browser.
export const num = (n: number) => n.toLocaleString('en-US');
export const compact = (n: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const code = (s: number, e: number) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
const names = (type: 'language' | 'region') => { const d = new Intl.DisplayNames(undefined, { type }); return (c: string) => { try { return d.of(c) ?? c; } catch { return c; } }; };
export const languageName = names('language');
export const countryName = names('region');
/** 110 minutes as "1h 50m". */
export const fmtLength = (min: number) => [min >= 60 && `${Math.floor(min / 60)}h`, (min % 60 || min < 60) && `${min % 60}m`].filter(Boolean).join(' ');
export const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1e3)} kB`);
