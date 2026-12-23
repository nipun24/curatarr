import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../auth.ts';
import { dirs } from '../config.ts';
import { decrypt, randomToken } from '../crypto.ts';
import { all, get, now, run } from '../db.ts';
import { enqueue, type JobContext } from '../jobs.ts';
import { errText } from '../log.ts';
import { rereadJellyfin } from '../jellyfin.ts';
import { rereadPlex } from '../plex.ts';
import { publicTitle, type Title } from '../titles.ts';
import { applyImport, previewImport, sealImport, undoImport, type Choices, type ImportOptions, type TitleGroup } from './apply.ts';
import { parseUpload, type Parsed } from './parse.ts';
import { fetchTrakt } from './trakt.ts';

/**
 * An import moves through these states: reading, ready (waiting for a decision), applying, done, undone.
 * Between reading and applying, the parsed entries and their matches wait in one file per import.
 */
interface ImportRow {
  id: number; user_id: number; name: string; source: string | null; status: 'reading' | 'ready' | 'applying' | 'done' | 'failed' | 'undone'; file: string | null;
  options: string; choices: string; summary: string | null; report: string | null; error: string | null; job_id: number | null; created_at: string; applied_at: string | null;
}
interface Staged { parsed: Parsed; groups: TitleGroup[] }
const KEEP_DAYS = 14;
const drop = (file: string | null) => { if (file) fs.rmSync(path.join(dirs().uploads, path.basename(file)), { force: true }); };

export function getImport(id: number, userId: number): ImportRow {
  const i = get<ImportRow>('SELECT * FROM imports WHERE id = ? AND user_id = ?', id, userId);
  if (!i) throw new AppError(404, 'That import does not exist');
  return i;
}
export function publicImport(i: ImportRow) {
  const job = i.status === 'reading' || i.status === 'applying' ? get<{ message: string | null; progress: number | null }>('SELECT message, progress FROM jobs WHERE id = ?', i.job_id) : undefined;
  return {
    id: i.id, name: i.name, source: i.source, status: i.status, error: i.error, message: job?.message ?? null, progress: job?.progress ?? null, createdAt: i.created_at, appliedAt: i.applied_at,
    summary: i.summary ? JSON.parse(i.summary) : null, report: i.report ? JSON.parse(i.report) : null, changed: Object.keys(JSON.parse(i.choices)).length, canUndo: i.status === 'done' || (i.status === 'failed' && !!i.applied_at),
  };
}
export const listImports = (userId: number) => all<ImportRow>('SELECT * FROM imports WHERE user_id = ? ORDER BY id DESC LIMIT 30', userId).map(publicImport);

function open(userId: number, name: string, options: ImportOptions, type: string, payload: object) {
  const id = Number(run("INSERT INTO imports (user_id, name, status, options, created_at) VALUES (?, ?, 'reading', ?, ?)", userId, name.slice(0, 200), JSON.stringify(options), now()).lastInsertRowid);
  run('UPDATE imports SET job_id = ? WHERE id = ?', enqueue(type, { ...payload, importId: id }, userId).id, id);
  return publicImport(getImport(id, userId));
}
export function startFileImport(userId: number, name: string, data: Buffer, options: ImportOptions) {
  const file = randomToken(12);
  fs.writeFileSync(path.join(dirs().uploads, file), data, { mode: 0o600 });
  return open(userId, name, options, 'import.read', { file });
}
export const startTraktImport = (userId: number, token: string) => open(userId, 'Trakt account', { ratingsAsWatched: false }, 'import.trakt', { token });

const fail = (id: number, e: unknown) => run("UPDATE imports SET status = 'failed', error = ? WHERE id = ?", errText(e), id);

async function stage(importId: number, c: JobContext, load: () => Promise<Parsed>) {
  const i = get<ImportRow>('SELECT * FROM imports WHERE id = ?', importId);
  if (!i || i.status !== 'reading') return; // discarded meanwhile
  try {
    const parsed = await load();
    const { report, groups } = await previewImport(i.user_id, parsed, JSON.parse(i.options), c.progress);
    const file = `${randomToken(12)}.json`;
    fs.writeFileSync(path.join(dirs().uploads, file), JSON.stringify({ parsed, groups } satisfies Staged), { mode: 0o600 });
    const count = (how: TitleGroup['how']) => groups.filter((g) => g.entries && g.how === how).length;
    const summary = { ...report, titles: { id: count('id'), name: count('name'), found: count('found'), guess: count('guess'), new: count('new'), none: count('none') } };
    if (!run("UPDATE imports SET status = 'ready', source = ?, file = ?, summary = ? WHERE id = ? AND status = 'reading'", parsed.source, file, JSON.stringify(summary), importId).changes) drop(file);
  } catch (e) { fail(importId, e); throw e; }
}
export async function readJob(p: { importId: number; file: string }, c: JobContext) {
  c.progress('Reading the file');
  const full = path.join(dirs().uploads, path.basename(p.file));
  const name = get<ImportRow>('SELECT * FROM imports WHERE id = ?', p.importId)?.name ?? '';
  // The upload is only deleted once it has been read, so a restart in between can start over.
  try { await stage(p.importId, c, async () => parseUpload(name, fs.readFileSync(full))); } finally { drop(p.file); }
}
export const traktJob = (p: { importId: number; token: string }, c: JobContext) => stage(p.importId, c, () => fetchTrakt(decrypt(p.token), c.progress));

function staged(i: ImportRow): Staged {
  try { return JSON.parse(fs.readFileSync(path.join(dirs().uploads, path.basename(i.file!)), 'utf8')); } catch { throw new AppError(410, 'The uploaded file is no longer stored. Discard this import and upload it again.'); }
}
const waiting = (id: number, userId: number) => {
  const i = getImport(id, userId);
  if (i.status !== 'ready') throw new AppError(409, 'This import is no longer waiting for a decision');
  return i;
};

/** Titles as the file names them next to what they matched, with the ones worth checking first. */
export function matches(id: number, userId: number, show: 'check' | 'all', page: number, size: number) {
  const i = waiting(id, userId);
  const choices = JSON.parse(i.choices) as Choices;
  const rank = { none: 0, guess: 1, new: 2, found: 3, name: 4, id: 5 };
  const groups = staged(i).groups.filter((g) => g.entries && (show === 'all' || g.how === 'none' || g.how === 'guess' || g.index in choices)).sort((a, b) => rank[a.how] - rank[b.how] || b.entries - a.entries || a.index - b.index);
  return {
    total: groups.length,
    items: groups.slice((page - 1) * size, page * size).map((g) => {
      const changed = g.index in choices;
      const titleId = changed ? choices[g.index] : g.titleId;
      const t = titleId ? get<Title>('SELECT * FROM titles WHERE id = ?', titleId) : undefined;
      return { ...g, changed, leftOut: changed && choices[g.index] === null, match: t ? { ...publicTitle(t), overview: undefined } : null };
    }),
  };
}
/** `titleId`: a number picks a title, null leaves the entry out, undefined goes back to the automatic match. */
export function choose(id: number, userId: number, index: number, titleId: number | null | undefined) {
  const i = waiting(id, userId);
  const g = staged(i).groups.find((x) => x.index === index);
  if (!g) throw new AppError(404, 'That entry is not part of this import');
  if (titleId && get<Title>('SELECT * FROM titles WHERE id = ?', titleId)?.kind !== g.kind) throw new AppError(400, `Choose a ${g.kind}`);
  const choices = JSON.parse(i.choices) as Choices;
  if (titleId === undefined) delete choices[index]; else choices[index] = titleId;
  run('UPDATE imports SET choices = ? WHERE id = ?', JSON.stringify(choices), id);
}
export function apply(id: number, userId: number) {
  staged(waiting(id, userId)); // fail now, not in the background, if the file is gone
  if (!run("UPDATE imports SET status = 'applying', applied_at = ? WHERE id = ? AND status = 'ready'", now(), id).changes) throw new AppError(409, 'This import has already been started');
  run('UPDATE imports SET job_id = ? WHERE id = ?', enqueue('import.apply', { importId: id }, userId).id, id);
  return publicImport(getImport(id, userId));
}
export async function applyJob(p: { importId: number }, c: JobContext) {
  const i = get<ImportRow>('SELECT * FROM imports WHERE id = ?', p.importId);
  if (!i || i.status !== 'applying') return;
  try {
    const { parsed, groups } = staged(i);
    const report = await applyImport(i.id, i.user_id, parsed, JSON.parse(i.options), JSON.parse(i.choices), groups, c.progress);
    run("UPDATE imports SET status = 'done', report = ?, file = NULL WHERE id = ?", JSON.stringify(report), i.id);
    drop(i.file);
    enqueue('shows.refresh');
    return report;
  } catch (e) {
    sealImport(i.id, i.user_id); // what was written so far can still be undone
    fail(i.id, e);
    throw e;
  }
}
export function undo(id: number, userId: number) {
  const i = getImport(id, userId);
  if (!publicImport(i).canUndo) throw new AppError(409, 'There is nothing to undo for this import');
  const r = undoImport(id, userId);
  run("UPDATE imports SET status = 'undone', file = NULL WHERE id = ?", id);
  drop(i.file);
  // Plays from a media server that matched an imported one were skipped at the time, so its history has to be read again.
  rereadPlex();
  rereadJellyfin('all');
  return r;
}
export function discard(id: number, userId: number) {
  const i = getImport(id, userId);
  if (i.status === 'applying') throw new AppError(409, 'Wait for the import to finish, then undo it');
  if (publicImport(i).canUndo) throw new AppError(409, 'Undo this import instead');
  run('DELETE FROM imports WHERE id = ?', id);
  drop(i.file);
}
/** Forgets previews nobody acted on, and files no import refers to. */
export function tidyImports() {
  const old = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString();
  run("DELETE FROM imports WHERE status = 'ready' AND created_at < ?", old);
  const used = new Set(all<{ file: string }>('SELECT file FROM imports WHERE file IS NOT NULL').map((x) => x.file));
  for (const f of fs.readdirSync(dirs().uploads)) {
    const full = path.join(dirs().uploads, f);
    if (!used.has(f) && fs.statSync(full).mtimeMs < Date.now() - 86400_000) fs.rmSync(full, { force: true });
  }
}
