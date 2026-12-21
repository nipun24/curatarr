import { config } from './config.ts';
import { all, get, now, run } from './db.ts';
import { errText, log } from './log.ts';

export interface Job {
  id: number; type: string; status: 'queued' | 'running' | 'done' | 'failed'; user_id: number | null; payload: string;
  message: string | null; progress: number | null; result: string | null; error: string | null;
  created_at: string; started_at: string | null; finished_at: string | null;
}
export interface JobContext { userId: number | null; progress: (message: string, fraction?: number) => void; /** True once the app is shutting down. Long jobs should throw then; they are started again later. */ stopping: () => boolean }
type Handler = (payload: any, ctx: JobContext) => Promise<unknown>;
interface Definition { handler: Handler; everyMinutes?: number; enabled?: () => boolean; label: string }

const defs = new Map<string, Definition>();
const active = new Set<string>();
let timer: NodeJS.Timeout | undefined;
let stopping = false;

export const defineJob = (type: string, def: Definition) => { defs.set(type, def); };

/** Queues a job. Jobs without a payload are not queued twice. */
export function enqueue(type: string, payload?: object, userId: number | null = null): Job {
  if (!payload) {
    const open = get<Job>("SELECT * FROM jobs WHERE type = ? AND status IN ('queued','running')", type);
    if (open) return open;
  }
  const r = run("INSERT INTO jobs (type, status, user_id, payload, created_at) VALUES (?, 'queued', ?, ?, ?)", type, userId, JSON.stringify(payload ?? {}), now());
  setImmediate(pump);
  return get<Job>('SELECT * FROM jobs WHERE id = ?', r.lastInsertRowid)!;
}

/** Runs queued work: one job of each type at a time, so a slow catalogue refresh does not hold up Plex. */
function pump() {
  if (stopping) return;
  for (const job of all<Job>("SELECT * FROM jobs WHERE status = 'queued' ORDER BY id")) {
    if (active.has(job.type)) continue;
    active.add(job.type);
    void execute(job).finally(() => { active.delete(job.type); setImmediate(pump); });
  }
}

async function execute(job: Job) {
  run("UPDATE jobs SET status = 'running', started_at = ? WHERE id = ?", now(), job.id);
  const started = Date.now();
  let written = 0;
  try {
    const def = defs.get(job.type);
    if (!def) throw new Error(`Unknown job type ${job.type}`);
    const result = await def.handler(JSON.parse(job.payload), {
      userId: job.user_id, stopping: () => stopping,
      progress: (message, fraction) => {
        if (Date.now() - written < 500) return;
        written = Date.now();
        run('UPDATE jobs SET message = ?, progress = ? WHERE id = ?', message, fraction ?? null, job.id);
      },
    });
    run("UPDATE jobs SET status = 'done', progress = 1, message = NULL, result = ?, finished_at = ? WHERE id = ?", JSON.stringify(result ?? null), now(), job.id);
    log.info('Job finished', { job: job.type, ms: Date.now() - started });
  } catch (e) {
    if (stopping) return;
    run("UPDATE jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?", errText(e), now(), job.id);
    log.error('Job failed', { job: job.type, error: errText(e) });
  }
}

function tick() {
  for (const [type, d] of defs) {
    if (!d.everyMinutes || (d.enabled && !d.enabled())) continue;
    const last = get<{ created_at: string; status: string }>('SELECT created_at, status FROM jobs WHERE type = ? ORDER BY id DESC LIMIT 1', type);
    // A failed run is tried again after an hour at most, rather than waiting out a long interval.
    const wait = last?.status === 'failed' ? Math.min(60, d.everyMinutes) : d.everyMinutes;
    if (!last || Date.now() - Date.parse(last.created_at) >= wait * 60_000) enqueue(type);
  }
  run("DELETE FROM jobs WHERE status IN ('done','failed') AND id NOT IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY type ORDER BY id DESC) r FROM jobs) WHERE r <= 30)");
  run('DELETE FROM sessions WHERE expires_at < ?', now());
}

export function startJobs() {
  stopping = false;
  // Imports read an uploaded file that is still on disk, and every job is safe to repeat.
  run("UPDATE jobs SET status = 'queued', started_at = NULL WHERE status = 'running'");
  tick();
  pump();
  timer = setInterval(tick, 60_000);
}
/** Waits for running jobs to end. False if some are still going. */
export async function stopJobs(graceMs = 8000): Promise<boolean> {
  stopping = true;
  clearInterval(timer);
  const until = Date.now() + graceMs;
  while (active.size && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  return !active.size;
}
export function resumeJobs() {
  if (config.backgroundJobs) startJobs(); else { stopping = false; pump(); }
}

export const schedules = () => [...defs].filter(([, d]) => d.everyMinutes).map(([type, d]) => ({
  type, label: d.label, everyMinutes: d.everyMinutes!, enabled: d.enabled ? d.enabled() : true,
  last: publicJob(get<Job>('SELECT * FROM jobs WHERE type = ? ORDER BY id DESC LIMIT 1', type)),
}));
export const isScheduled = (type: string) => !!defs.get(type)?.everyMinutes;
export const publicJob = (j: Job | undefined) => j && {
  id: j.id, type: j.type, status: j.status, message: j.message, progress: j.progress, error: j.error,
  result: j.result ? JSON.parse(j.result) : null, createdAt: j.created_at, startedAt: j.started_at, finishedAt: j.finished_at,
};
