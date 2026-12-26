import fs from 'node:fs';
import path from 'node:path';
import { LRUCache } from 'lru-cache';
import { dirs } from './config.ts';
import { errText, log } from './log.ts';
import { HttpError, request } from './net.ts';
import { getSettings } from './settings.ts';

/**
 * Copies of posters, artwork and faces, so that browsers never contact the services they come from. A key is a path without its
 * extension: `12` is the poster of title 12, `cast/abc` a face. When there is no more room, the copies unseen for longest go first.
 * The files are all there is to remember: one was fetched at its modification time, and last seen at its access time.
 */
interface Copy { ext: string; size: number; got: number; seen: number }

const DAY = 86400_000;
const OLD = 150 * DAY; // then it is fetched again when somebody looks at it, and deleted if nobody does
const TOO_OLD = 180 * DAY; // TMDB's terms allow copies for six months
const GB = 1e9;
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const FOLDERS = ['', 'cast', 'backdrop'];

const fileOf = (key: string, c: Copy) => path.join(dirs().images, `${key}.${c.ext}`);
const remove = (key: string, c: Copy) => fs.rmSync(fileOf(key, c), { force: true });
const limit = () => { const gb = getSettings('pictures').limitGb; return gb === null ? Infinity : Math.max(1, Math.floor(gb * GB)); };

let cache: LRUCache<string, Copy> | undefined;
function copies() {
  if (cache) return cache;
  const c = new LRUCache<string, Copy>({
    maxSize: Math.min(limit(), Number.MAX_SAFE_INTEGER), sizeCalculation: (x) => Math.max(1, x.size),
    dispose: (x, key, why) => { if (why === 'evict') remove(key, x); },
  });
  const found: [string, Copy][] = [];
  for (const folder of FOLDERS) {
    const dir = path.join(dirs().images, folder);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = /^([\w-]+)\.(jpg|png|webp)$/.exec(f), s = m && fs.statSync(path.join(dir, f), { throwIfNoEntry: false });
      if (m && s?.isFile()) found.push([path.posix.join(folder, m[1]!), { ext: m[2]!, size: s.size, got: s.mtimeMs, seen: Math.max(s.atimeMs, s.mtimeMs) }]);
    }
  }
  // Oldest first, so that anything over the limit pushes those out.
  for (const [key, x] of found.sort((a, b) => a[1].seen - b[1].seen)) c.set(key, x);
  return (cache = c);
}
/** After the limit or the files changed. Makes room at once if there is too much. */
export function reopenPictures() { cache = undefined; copies(); }

export const pictureUse = () => ({ bytes: copies().calculatedSize, count: copies().size });
/** Whether pictures may be fetched before anybody asks. Never at the cost of one that somebody looked at. */
export const roomAhead = () => copies().calculatedSize < limit() * 0.9;
export const hasPicture = (key: string) => copies().has(key);

let slots = 12;
const waiting: (() => void)[] = [];
export async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (slots > 0) slots--; else await new Promise<void>((r) => waiting.push(r));
  try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else slots++; }
}

/** Fetches a picture, and only then puts it in place of an earlier copy. */
export async function savePicture(key: string, url: string): Promise<string> {
  const res = await request(url, { timeout: 15_000, retries: 1 });
  const ext = TYPES[(res.headers.get('content-type') ?? '').split(';')[0]!];
  if (!res.ok || !ext) throw new Error(`picture answered ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > 15 * 1024 * 1024) throw new Error('picture is too large');
  const at = Date.now(), x: Copy = { ext, size: body.length, got: at, seen: at }, file = fileOf(key, x);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.part`, body);
  fs.renameSync(`${file}.part`, file);
  const before = copies().peek(key);
  if (before && before.ext !== ext) remove(key, before);
  copies().set(key, x);
  return file;
}

const renewing = new Set<string>(), notBefore = new Map<string, number>();
let quietUntil = 0;
async function renew(key: string, url: string) {
  renewing.add(key);
  try { await limited(() => savePicture(key, url)); notBefore.delete(key); } catch (e) {
    // No answer at all: leave that service alone for a while. An answer such as "not found" is about this picture only.
    if (e instanceof HttpError) quietUntil = Date.now() + 10 * 60_000; else notBefore.set(key, Date.now() + DAY);
    log.debug('Kept an old picture', { key, error: errText(e) });
  } finally { renewing.delete(key); }
}

/** The local copy, if there is one. An old one is shown once more while `url` is fetched to replace it. */
export function findPicture(key: string, url?: string | null): string | undefined {
  const x = copies().get(key);
  if (!x) return undefined;
  const file = fileOf(key, x), at = Date.now();
  if (!fs.existsSync(file)) { copies().delete(key); return undefined; } // somebody emptied the folder
  if (at - x.seen > DAY) {
    x.seen = at;
    try { fs.utimesSync(file, new Date(at), new Date(x.got)); } catch { /* a read-only folder still shows pictures */ }
  }
  if (url && at - x.got > OLD && !renewing.has(key) && at > quietUntil && at > (notBefore.get(key) ?? 0)) void renew(key, url);
  return file;
}

/** Deletes copies nobody looked at for 150 days, and any that could not be renewed in time. */
export function tidyPictures() {
  const at = Date.now();
  let deleted = 0;
  for (const [key, x] of [...copies().entries()]) {
    if (at - x.got <= OLD || (at - x.seen <= OLD && at - x.got <= TOO_OLD)) continue;
    remove(key, x); copies().delete(key); deleted++;
  }
  for (const folder of FOLDERS) {
    const dir = path.join(dirs().images, folder);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (f.endsWith('.part') && at - (fs.statSync(full, { throwIfNoEntry: false })?.mtimeMs ?? at) > DAY) fs.rmSync(full, { force: true }); // from a download that was cut off
    }
  }
  return { deleted, ...pictureUse() };
}
