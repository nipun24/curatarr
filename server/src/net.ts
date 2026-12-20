import dns from 'node:dns';
import net from 'node:net';
import { Agent, fetch as ufetch } from 'undici';
import { config } from './config.ts';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const UA = `Curatarr/${config.version}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Req { method?: string; headers?: Record<string, string>; body?: string; timeout?: number; retries?: number }

/** Fetch with a timeout, and retries on rate limits and gateway errors for idempotent requests. */
export async function request(url: string, o: Req = {}) {
  const retries = o.retries ?? (o.method && o.method !== 'GET' ? 0 : 2);
  for (let attempt = 0; ; attempt++) {
    const host = new URL(url).host;
    try {
      const res = await ufetch(url, {
        method: o.method, body: o.body, headers: { 'User-Agent': UA, ...o.headers }, signal: AbortSignal.timeout(o.timeout ?? 20_000),
      });
      if (attempt < retries && (res.status === 429 || res.status >= 502)) {
        await res.body?.cancel();
        await sleep(Math.min(Number(res.headers.get('retry-after')) * 1000 || 1000 * 2 ** attempt, 30_000));
        continue;
      }
      return res;
    } catch (e) {
      if (attempt < retries) { await sleep(500 * 2 ** attempt); continue; }
      const name = (e as Error).name;
      const why = name === 'TimeoutError' ? 'timed out' : ((e as Error).cause as Error | undefined)?.message || (e as Error).message;
      throw new HttpError(0, `Could not reach ${host}: ${why}`);
    }
  }
}

export async function json<T = any>(url: string, o: Req = {}): Promise<T> {
  const res = await request(url, { ...o, headers: { Accept: 'application/json', ...o.headers } });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, `${new URL(url).host} answered ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(res.status, `${new URL(url).host} did not return JSON. Check the address.`);
  }
}

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(a, p, 'ipv6');

export function isPrivateAddress(ip: string) {
  const v = net.isIP(ip);
  return v === 0 || blocked.check(ip, v === 6 ? 'ipv6' : 'ipv4');
}

// The check runs inside the connection's own DNS lookup, so a name cannot resolve differently afterwards.
const publicOnly = new Agent({
  connect: {
    lookup: (host, opts, cb) => {
      dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
        if (err) return cb(err, '', 4);
        const list = addrs as dns.LookupAddress[];
        if (list.some((a) => isPrivateAddress(a.address))) return cb(new Error('address is on a private network'), '', 4);
        if (opts.all) return (cb as any)(null, list);
        cb(null, list[0]!.address, list[0]!.family);
      });
    },
  },
});

/** For URLs typed in by users. Refuses private addresses so that a list cannot probe the local network. */
export async function fetchUserUrl(url: string, maxBytes = 20 * 1024 * 1024): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    const u = new URL(current);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https addresses are supported');
    const literal = u.hostname.replace(/^\[|\]$/g, '');
    const guard = !config.allowPrivateListUrls;
    if (guard && net.isIP(literal) && isPrivateAddress(literal)) throw new Error('That address is on a private network. Set ALLOW_PRIVATE_LIST_URLS=true to permit this.');
    let res;
    try {
      res = await ufetch(current, { redirect: 'manual', dispatcher: guard ? publicOnly : undefined, headers: { 'User-Agent': UA, Accept: 'application/json, text/csv, text/plain' }, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new Error(`Could not reach ${u.host}: ${((e as Error).cause as Error | undefined)?.message ?? (e as Error).message}`);
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) { await res.body?.cancel(); current = new URL(loc, current).href; continue; }
    if (!res.ok) throw new Error(`${u.host} answered ${res.status}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const c of res.body!) {
      size += c.length;
      if (size > maxBytes) throw new Error('The list is larger than 20 MB');
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new Error('Too many redirects');
}
