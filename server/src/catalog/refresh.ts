import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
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

/** Downloads to a temporary name and swaps it in, so a failed download never damages the copy already held. */
async function download(url: string, dest: string, minBytes: number): Promise<'updated' | 'unchanged'> {
  const headers: Record<string, string> = { ...UA };
  if (fs.existsSync(dest)) headers['If-Modified-Since'] = fs.statSync(dest).mtime.toUTCString();
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30 * 60_000) });
  if (res.status === 304) return 'unchanged';
  if (!res.ok || !res.body) throw new Error(`${new URL(url).host} answered ${res.status}`);
  const part = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body as ReadableStream), fs.createWriteStream(part));
  const size = fs.statSync(part).size;
  const expected = Number(res.headers.get('content-length'));
  if (size < minBytes || (expected && !res.headers.get('content-encoding') && expected !== size)) { fs.rmSync(part); throw new Error(`The download from ${new URL(url).host} was incomplete`); }
  fs.renameSync(part, dest);
  const modified = Date.parse(res.headers.get('last-modified') ?? '');
  if (modified) fs.utimesSync(dest, new Date(), new Date(modified));
  return 'updated';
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

export async function refreshCatalog(db: Db, o: RefreshOptions, progress: Progress = () => {}): Promise<RefreshResult> {
  const warnings: string[] = [];
  const file = (n: string) => path.join(o.cacheDir, n);
  const need = [['title.ratings.tsv.gz', 1000], ['title.basics.tsv.gz', 1000], ['title.episode.tsv.gz', 1000]] as const;
  for (const [i, [n, min]] of need.entries()) {
    progress(`Downloading ${n}`, i * 0.1);
    try {
      await download(`${o.datasetUrl}/${n}`, file(n), min);
    } catch (e) {
      if (!fs.existsSync(file(n))) throw new Error(`Could not download ${n}, and there is no earlier copy to use: ${(e as Error).message}`);
      warnings.push(`Used the earlier copy of ${n}: ${(e as Error).message}`);
    }
  }
  progress('Reading ratings', 0.35);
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
  const upsert = db.prepare(`INSERT INTO titles (kind, type, imdb_id, title, original_title, norm, norm_original, year, end_year, runtime, genres, rating, votes, weighted, trend)
    VALUES (@kind, @type, @imdb, @title, @orig, @norm, @normOrig, @year, @end, @runtime, @genres, @rating, @votes, @weighted, @trend)
    ON CONFLICT(imdb_id) DO UPDATE SET type = excluded.type, title = excluded.title, original_title = excluded.original_title, norm = excluded.norm,
      norm_original = excluded.norm_original, year = excluded.year, end_year = excluded.end_year, runtime = coalesce(excluded.runtime, runtime), genres = excluded.genres,
      rating = excluded.rating, weighted = excluded.weighted,
      trend = trend * @decay + CASE WHEN votes > 0 THEN max(0, excluded.votes - votes) ELSE 0 END, votes = excluded.votes
    WHERE titles.kind = excluded.kind AND (votes <> excluded.votes OR rating IS NOT excluded.rating OR trend > 0.05 OR title <> excluded.title OR year IS NOT excluded.year
      OR end_year IS NOT excluded.end_year OR genres <> excluded.genres OR type <> excluded.type)`);
  const writeBatch = db.transaction((rows: object[]) => { for (const r of rows) upsert.run(r); });

  progress('Updating titles', 0.4);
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
      batch.push({
        kind, type, imdb, title: f[2], orig, norm: n, normOrig: no !== n ? no : null, year: y, end: num(f[6]), runtime: num(f[7]),
        genres: f[8] && f[8] !== '\\N' ? packed(f[8].split(',')) : '', rating, votes, weighted: weigh(kind, rating, votes),
        trend: first ? (y !== null && y >= year ? votes / 26 : 0) : votes, decay,
      });
      seen++;
      if (batch.length >= 1000) { writeBatch(batch); batch = []; }
      if (seen % 50_000 === 0) progress(`Updating titles: ${seen.toLocaleString('en')}`, Math.min(0.85, 0.4 + seen / 1_200_000));
    }
  }
  if (batch.length) writeBatch(batch);
  if (seen === 0) throw new Error('The IMDb dataset contained no titles. Its format may have changed; the existing catalogue is untouched.');

  let mapped = 0;
  // The ID map that ships with the app is a starting point, so that lists work before TMDB has been asked. What TMDB says always wins.
  fs.rmSync(file('crosswalk.tsv'), { force: true }); // left by versions that downloaded the map
  if (o.seedFile && fs.existsSync(o.seedFile)) {
    progress('Filling in known TMDB and TVDB IDs', 0.88);
    const map = await readCrosswalk(o.seedFile);
    const upd = db.prepare(`UPDATE titles SET tmdb_id = coalesce(tmdb_id, CASE kind WHEN 'movie' THEN @m ELSE @t END), tvdb_id = coalesce(tvdb_id, CASE kind WHEN 'show' THEN @v END),
      languages = CASE languages WHEN '' THEN @l ELSE languages END, countries = CASE countries WHEN '' THEN @c ELSE countries END
      WHERE imdb_id = @i AND tmdb_synced_at IS NULL AND (tmdb_id IS NULL OR tvdb_id IS NULL OR languages = '' OR countries = '')`);
    const apply = db.transaction((rows: [string, { m?: number; t?: number; v?: number; l: Set<string>; c: Set<string> }][]) => {
      for (const [i, e] of rows) mapped += upd.run({ i, m: e.m ?? null, t: e.t ?? null, v: e.v ?? null, l: packed(e.l), c: packed(e.c) }).changes;
    });
    const entries = [...map];
    for (let i = 0; i < entries.length; i += 2000) apply(entries.slice(i, i + 2000));
  }
  progress('Finishing', 0.97);
  const merged = mergeStubs(db);
  db.prepare('INSERT INTO catalog_state VALUES (1, ?) ON CONFLICT DO UPDATE SET refreshed_at = excluded.refreshed_at').run(new Date().toISOString());
  db.pragma('analysis_limit = 2000'); // a sample is enough, and nobody can write meanwhile
  db.exec('ANALYZE');
  db.pragma('wal_checkpoint(TRUNCATE)');
  const titles = (db.prepare('SELECT count(*) n FROM titles').get() as { n: number }).n;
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
