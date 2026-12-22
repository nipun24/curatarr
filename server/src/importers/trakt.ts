import { config } from '../config.ts';
import { AppError } from '../auth.ts';
import { HttpError, json, request } from '../net.ts';
import { getSettings } from '../settings.ts';
import { trakt, type Parsed } from './parse.ts';

const API = config.traktUrl;
const creds = () => {
  const s = getSettings('trakt');
  if (!s.clientId || !s.clientSecret) throw new AppError(400, 'Add a Trakt client ID and secret in Settings first, or upload a Trakt export file instead');
  return s;
};
const post = (path: string, body: object) => request(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export async function startDevice() {
  const res = await post('/oauth/device/code', { client_id: creds().clientId });
  if (!res.ok) throw new AppError(502, `Trakt answered ${res.status}. Check the client ID.`);
  const d = (await res.json()) as any;
  return { deviceCode: d.device_code as string, userCode: d.user_code as string, url: d.verification_url as string, interval: d.interval as number, expiresIn: d.expires_in as number };
}

/** Returns a token once the user has approved the code, or undefined while waiting. */
export async function pollDevice(deviceCode: string): Promise<string | undefined> {
  const s = creds();
  const res = await post('/oauth/device/token', { code: deviceCode, client_id: s.clientId, client_secret: s.clientSecret });
  if (res.ok) return ((await res.json()) as any).access_token;
  await res.body?.cancel();
  if (res.status === 400 || res.status === 429) return undefined;
  throw new AppError(400, res.status === 418 ? 'The request was declined on Trakt' : 'The code expired. Start again.');
}

/** Copies an account into the same documents as Trakt's own export, so both routes share one parser. */
export async function fetchTrakt(token: string, progress: (m: string) => void): Promise<Parsed> {
  const headers = { 'trakt-api-version': '2', 'trakt-api-key': creds().clientId, Authorization: `Bearer ${token}` };
  const docs = new Map<string, any>();
  const paged = async (path: string, name: string) => {
    for (let page = 1, pages = 1; page <= pages; page++) {
      progress(`Reading ${name}${pages > 1 ? ` (${page} of ${pages})` : ''}`);
      const res = await request(`${API}${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=250`, { headers });
      if (!res.ok) { await res.body?.cancel(); throw new HttpError(res.status, `Trakt answered ${res.status} for ${name}`); }
      pages = Number(res.headers.get('x-pagination-page-count')) || 1;
      docs.set(`${name}-${page}.json`, await res.json());
    }
  };
  await paged('/sync/history', 'watched-history');
  for (const k of ['movies', 'shows']) await paged(`/sync/ratings/${k}`, `ratings-${k}`);
  await paged('/sync/watchlist', 'lists-watchlist');
  const lists = await json<any[]>(`${API}/users/me/lists`, { headers });
  docs.set('lists-lists.json', lists);
  for (const l of lists) await paged(`/users/me/lists/${l.ids.trakt}/items/movie,show`, `lists-list-${l.ids.trakt}`);
  return { source: 'Trakt', items: trakt(docs) };
}
