import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { createGunzip } from 'node:zlib';
import type { Db } from '../db.ts';
import { mergeStubs, norm, TRACKED } from '../titles.ts';

export interface RefreshOptions { cacheDir: string; seedFile?: string; datasetUrl: string; minVotes: number }
export interface RefreshResult { titles: number; added: number; mapped: number; merged: number; warnings: string[] }
type Progress = (message: string, fraction: number) => void;

const UA = { 'User-Agent': 'Curatarr' };

/** Yields decoded lines in batches. Awaiting one line at a time is far too slow for 12 million of them. */
async function* lineBatches(file: string): AsyncGenerator<string[]> {
  const gunzip = createGunzip();
  const src = fs.createReadStream(file, { highWaterMark: 1 << 20 });
  src.on('error', (e) => gunzip.destroy(e));
  src.pipe(gunzip);
  gunzip.setEncoding('utf8');
  let rest = '';
  for await (const chunk of gunzip) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    yield lines;
  }
  if (rest) yield [rest];
}

const size = (f: string) => (fs.existsSync(f) ? fs.statSync(f).size : 0);
const STALLED = 60_000;

/**
 * Downloads to a temporary name and swaps it in, so a failed download never damages the copy already held.
 * What arrived before an interruption is kept, and the next attempt goes on from there if the file is still the same one.
 */
async function download(url: string, dest: string, minBytes: number, signal: AbortSignal, onBytes: (got: number, total: number) => void): Promise<void> {
  const host = new URL(url).host, part = `${dest}.part`, tagFile = `${part}.tag`;
  const discard = () => { for (const f of [part, tagFile]) fs.rmSync(f, { force: true }); };
  for (let attempt = 1; ; attempt++) {
    const headers: Record<string, string> = { ...UA };
    const tag = size(part) && fs.existsSync(tagFile) ? fs.readFileSync(tagFile, 'utf8') : '';
    if (tag) Object.assign(headers, { Range: `bytes=${size(part)}-`, 'If-Range': tag });
    else if (fs.existsSync(dest)) headers['If-Modified-Since'] = fs.statSync(dest).mtime.toUTCString();
    // A slow connection may take as long as it needs. One that delivers nothing is given up.
    const stall = new AbortController();
    const timer = setTimeout(() => stall.abort(new Error(`${host} stopped sending`)), STALLED);
    let started = false;
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.any([signal, stall.signal]) });
      if (res.status === 304) return;
      if (res.status === 416) { discard(); throw new Error(`${host} answered 416`); }
      if (!res.ok || !res.body) throw new Error(`${host} answered ${res.status}`);
      const resumed = res.status === 206;
      let got = resumed ? size(part) : 0;
      const length = res.headers.get('content-encoding') ? 0 : Number(res.headers.get('content-length'));
      const total = length && got + length;
      if (!resumed) {
        discard();
        const etag = res.headers.get('etag');
        if (etag && !etag.startsWith('W/')) fs.writeFileSync(tagFile, etag);
      }
      started = true;
      const count = new Transform({ transform(chunk: Buffer, _enc, done) { timer.refresh(); onBytes((got += chunk.length), total); done(null, chunk); } });
      await pipeline(Readable.fromWeb(res.body as ReadableStream), count, fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
      if (size(part) < minBytes || (total && total !== size(part))) { discard(); throw new Error(`The download from ${host} was incomplete`); }
      fs.renameSync(part, dest);
      fs.rmSync(tagFile, { force: true });
      const modified = Date.parse(res.headers.get('last-modified') ?? '');
      if (modified) fs.utimesSync(dest, new Date(), new Date(modified));
      return;
    } catch (e) {
      // Only a connection lost midway is worth another try straight away, and only if it can go on from there.
      if (signal.aborted || !started || attempt >= 5 || !fs.existsSync(tagFile)) throw stall.signal.aborted ? stall.signal.reason : e;
      await new Promise((r) => setTimeout(r, attempt * 1000));
    } finally {
      clearTimeout(timer);
    }
  }
}

const num = (s: string | undefined) => (!s || s === '\\N' ? null : Number(s));
const KIND: Record<string, 'movie' | 'show'> = { movie: 'movie', tvMovie: 'movie', video: 'movie', tvSpecial: 'movie', short: 'movie', tvShort: 'movie', tvSeries: 'show', tvMiniSeries: 'show' };
const CORE = new Set(['movie', 'tvMovie', 'tvSeries', 'tvMiniSeries']);
const MINOR_VOTES = 500;

async function readCrosswalk(file: string) {
  const map = new Map<string, { m?: number; t?: number; v?: number; l: Set<string>; c: Set<string> }>();
  const eat = (lines: string[]) => {
    for (const line of lines) {
      const [i, m, t, v, l, c] = line.replace(/"(?:@[a-z-]+|\^\^<[^>]*>)?/g, '').split('\t');
      if (!i || !/^tt\d+$/.test(i)) continue;
      let e = map.get(i);
      if (!e) map.set(i, (e = { l: new Set(), c: new Set() }));
      // Items can carry several IDs. The lowest is the oldest entry and the least likely to be a duplicate.
      for (const [k, val] of [['m', m], ['t', t], ['v', v]] as const) {
        const n = Number(val);
        if (n > 0 && Number.isInteger(n) && (!e[k] || n < e[k]!)) e[k] = n;
      }
      if (l) e.l.add(l);
      if (c) e.c.add(c);
    }
  };
  for await (const b of lineBatches(file)) eat(b);
  return map;
}

const packed = (xs: Iterable<string>) => { const a = [...xs].sort(); return a.length ? `|${a.join('|')}|` : ''; };
const weigh = (kind: string, rating: number | null, votes: number) => {
  const m = kind === 'movie' ? 2500 : 1500;
  return rating ? (votes * rating + m * 6.5) / (votes + m) : 0;
};

/** `giveWay` is called before each batch is written, while no lock is held. */
export async function refreshCatalog(db: Db, o: RefreshOptions, progress: Progress = () => {}, giveWay: () => void = () => {}): Promise<RefreshResult> {
  const stop = new AbortController();
  // Everything still downloading ends with the refresh, so that a second attempt never writes to the same files.
  const downloads: Promise<unknown>[] = [];
  try { return await build(db, o, progress, giveWay, stop, downloads); } finally { stop.abort(); await Promise.allSettled(downloads); }
}

async function build(db: Db, o: RefreshOptions, progress: Progress, giveWay: () => void, stop: AbortController, downloads: Promise<unknown>[]): Promise<RefreshResult> {
  const warnings: string[] = [];
  const file = (n: string) => path.join(o.cacheDir, n);
  const sizes = new Map<string, [number, number]>();
  let told = 0;
  const tell = () => {
    if (Date.now() - told < 500) return;
    told = Date.now();
    const sum = (i: 0 | 1) => [...sizes.values()].reduce((n, x) => n + x[i], 0);
    const mb = (n: number) => Math.round(n / 1e6), got = sum(0), total = sum(1);
    progress(total ? `Downloading from IMDb: ${mb(got)} of ${mb(total)} MB` : `Downloading from IMDb: ${mb(got)} MB`, total ? 0.4 * Math.min(1, got / total) : 0);
  };
  const fetchFile = (n: string, shown: boolean) => {
    const p = download(`${o.datasetUrl}/${n}`, file(n), 1000, stop.signal, (got, total) => { if (shown) { sizes.set(n, [got, total]); tell(); } }).catch((e: Error) => {
      if (!fs.existsSync(file(n))) throw new Error(`Could not download ${n}, and there is no earlier copy to use: ${e.message}`);
      warnings.push(`Used the earlier copy of ${n}: ${e.message}`);
    });
    downloads.push(p);
    return p;
  };
  progress('Downloading from IMDb', 0);
  await Promise.all([fetchFile('title.ratings.tsv.gz', true), fetchFile('title.basics.tsv.gz', true)]);
  // Only a last resort for episode numbers, so the catalogue does not wait for it.
  const episodes = fetchFile('title.episode.tsv.gz', false).catch((e: Error) => { warnings.push(e.message); });

  progress('Reading ratings', 0.4);
  const ratings = new Map<number, number>(); // votes * 1000 + rating * 10
  for await (const lines of lineBatches(file('title.ratings.tsv.gz'))) {
    for (const l of lines) {
      const [id, r, v] = l.split('\t');
      if (id!.startsWith('tt')) ratings.set(Number(id!.slice(2)), Number(v) * 1000 + Math.round(Number(r) * 10));
    }
  }

  const state = db.prepare('SELECT refreshed_at FROM catalog_state').get() as { refreshed_at: string } | undefined;
  const first = !state;
  const decay = state ? 0.5 ** ((Date.now() - Date.parse(state.refreshed_at)) / (7 * 86400_000)) : 1;
  const year = new Date().getUTCFullYear();
  const tracked = new Set((db.prepare(`SELECT t.imdb_id FROM titles t WHERE t.imdb_id IS NOT NULL AND ${TRACKED}`).all() as { imdb_id: string }[]).map((r) => r.imdb_id));
  const before = (db.prepare('SELECT count(*) n FROM titles').get() as { n: number }).n;

  // trend is votes gained, halving every 7 days. On the first run there is no history, so this year's releases stand in.
  const upsert = db.prepare(`INSERT INTO titles (kind, type, imdb_id, title, original_title, norm, norm_original, year, end_year, runtime, genres, rating, votes, weighted, trend, tmdb_id, tvdb_id, languages, countries)
    VALUES (@kind, @type, @imdb, @title, @orig, @norm, @normOrig, @year, @end, @runtime, @genres, @rating, @votes, @weighted, @trend, @tmdb, @tvdb, @languages, @countries)
    ON CONFLICT(imdb_id) DO UPDATE SET type = excluded.type, title = excluded.title, original_title = excluded.original_title, norm = excluded.norm,
      norm_original = excluded.norm_original, year = excluded.year, end_year = excluded.end_year, runtime = coalesce(excluded.runtime, runtime), genres = excluded.genres,
      rating = excluded.rating, weighted = excluded.weighted,
      trend = trend * @decay + CASE WHEN votes > 0 THEN max(0, excluded.votes - votes) ELSE 0 END, votes = excluded.votes
    WHERE titles.kind = excluded.kind AND (votes <> excluded.votes OR rating IS NOT excluded.rating OR trend > 0.05 OR title <> excluded.title OR year IS NOT excluded.year
      OR end_year IS NOT excluded.end_year OR genres <> excluded.genres OR type <> excluded.type)`);
  const insert = db.transaction((rows: object[]) => { for (const r of rows) upsert.run(r); });
  const writeBatch = (rows: object[]) => { giveWay(); insert.immediate(rows); };

  // The ID map that ships with the app is a starting point, so that lists work before TMDB has been asked. What TMDB says always wins.
  fs.rmSync(file('crosswalk.tsv'), { force: true }); // left by versions that downloaded the map
  const known = o.seedFile && fs.existsSync(o.seedFile) ? await readCrosswalk(o.seedFile) : undefined;

  progress('Updating titles', 0.42);
  let seen = 0;
  let batch: object[] = [];
  for await (const lines of lineBatches(file('title.basics.tsv.gz'))) {
    for (const line of lines) {
      const tab = line.indexOf('\t');
      const type = line.slice(tab + 1, line.indexOf('\t', tab + 1));
      const kind = KIND[type];
      if (!kind) continue;
      const f = line.split('\t');
      const imdb = f[0]!;
      if (f[4] === '1') continue;
      const rv = ratings.get(Number(imdb.slice(2)));
      const votes = rv ? Math.floor(rv / 1000) : 0;
      const y = num(f[5]);
      const keep = tracked.has(imdb) || (CORE.has(type) ? votes >= o.minVotes || (y !== null && y >= year) : votes >= MINOR_VOTES);
      if (!keep) continue;
      const rating = rv ? (rv % 1000) / 10 : null;
      const orig = f[3] !== f[2] ? f[3]! : null;
      const n = norm(f[2]!);
      const no = orig ? norm(orig) : null;
      const ids = known?.get(imdb);
      batch.push({
        kind, type, imdb, title: f[2], orig, norm: n, normOrig: no !== n ? no : null, year: y, end: num(f[6]), runtime: num(f[7]),
        genres: f[8] && f[8] !== '\\N' ? packed(f[8].split(',')) : '', rating, votes, weighted: weigh(kind, rating, votes),
        trend: first ? (y !== null && y >= year ? votes / 26 : 0) : votes, decay,
        tmdb: (kind === 'movie' ? ids?.m : ids?.t) ?? null, tvdb: (kind === 'show' ? ids?.v : null) ?? null, languages: packed(ids?.l ?? []), countries: packed(ids?.c ?? []),
      });
      seen++;
      if (batch.length >= 500) { writeBatch(batch); batch = []; }
      if (seen % 50_000 === 0) progress(`Updating titles: ${seen.toLocaleString('en')}`, Math.min(0.85, 0.42 + seen / 1_200_000));
    }
  }
  if (batch.length) writeBatch(batch);
  if (seen === 0) throw new Error('The IMDb dataset contained no titles. Its format may have changed; the existing catalogue is untouched.');

  let mapped = 0;
  if (known) {
    // New titles were written with their IDs. This is for the ones that were here before, and touches only those that gain something.
    progress('Filling in known TMDB and TVDB IDs', 0.88);
    const upd = db.prepare(`UPDATE titles SET tmdb_id = coalesce(tmdb_id, CASE kind WHEN 'movie' THEN @m ELSE @t END), tvdb_id = coalesce(tvdb_id, CASE kind WHEN 'show' THEN @v END),
      languages = CASE languages WHEN '' THEN @l ELSE languages END, countries = CASE countries WHEN '' THEN @c ELSE countries END
      WHERE imdb_id = @i AND tmdb_synced_at IS NULL AND ((tmdb_id IS NULL AND CASE kind WHEN 'movie' THEN @m ELSE @t END IS NOT NULL)
        OR (tvdb_id IS NULL AND kind = 'show' AND @v IS NOT NULL) OR (languages = '' AND @l <> '') OR (countries = '' AND @c <> ''))`);
    const entries = [...known];
    const apply = db.transaction((rows: typeof entries) => {
      for (const [i, e] of rows) mapped += upd.run({ i, m: e.m ?? null, t: e.t ?? null, v: e.v ?? null, l: packed(e.l), c: packed(e.c) }).changes;
    });
    for (let i = 0; i < entries.length; i += 2000) { giveWay(); apply.immediate(entries.slice(i, i + 2000)); }
  }
  progress('Finishing', 0.97);
  giveWay();
  const merged = mergeStubs(db);
  db.prepare('INSERT INTO catalog_state VALUES (1, ?) ON CONFLICT DO UPDATE SET refreshed_at = excluded.refreshed_at').run(new Date().toISOString());
  db.pragma('analysis_limit = 2000'); // a sample is enough, and nobody can write meanwhile
  db.exec('ANALYZE');
  db.pragma('wal_checkpoint(TRUNCATE)');
  const titles = (db.prepare('SELECT count(*) n FROM titles').get() as { n: number }).n;
  await episodes;
  return { titles, added: Math.max(0, titles - before), mapped, merged, warnings };
}

/** Reads season and episode numbers for one show from the local IMDb file. The last resort when every online source is gone. */
export async function offlineEpisodes(cacheDir: string, imdbId: string): Promise<{ imdb: string; season: number; number: number }[]> {
  const f = path.join(cacheDir, 'title.episode.tsv.gz');
  if (!fs.existsSync(f)) return [];
  const needle = `\t${imdbId}\t`;
  const out: { imdb: string; season: number; number: number }[] = [];
  const gunzip = createGunzip();
  fs.createReadStream(f, { highWaterMark: 1 << 18 }).on('error', (e) => gunzip.destroy(e)).pipe(gunzip);
  gunzip.setEncoding('latin1');
  let rest = '';
  for await (const chunk of gunzip) {
    const text = rest + (chunk as string);
    const end = text.lastIndexOf('\n') + 1;
    for (let at = text.indexOf(needle); at !== -1 && at < end; at = text.indexOf(needle, at + 1)) {
      const [id, , s, n] = text.slice(text.lastIndexOf('\n', at) + 1, text.indexOf('\n', at)).split('\t');
      if (num(s) !== null && num(n) !== null) out.push({ imdb: id!, season: Number(s), number: Number(n) });
    }
    rest = text.slice(end);
  }
  return out;
}
