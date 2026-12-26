import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { config, dirs } from '../config.ts';
import { dbPath, get, writers } from '../db.ts';
import type { RefreshOptions, RefreshResult } from './refresh.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = import.meta.url.endsWith('.ts');
const seed = [path.join(here, '../../seed/crosswalk.tsv.gz'), path.join(here, '../seed/crosswalk.tsv.gz')].find((f) => fs.existsSync(f));

export function runRefresh(progress: (m: string, f: number) => void): Promise<RefreshResult> {
  const options: RefreshOptions = { cacheDir: dirs().cache, seedFile: seed, datasetUrl: config.imdbDatasetUrl, minVotes: config.minVotes };
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(here, source ? 'worker.ts' : 'worker.js'), { workerData: { dbFile: dbPath(), options, writers } });
    w.on('message', (m: { message?: string; fraction?: number; result?: RefreshResult; error?: string }) => {
      if (m.result) resolve(m.result);
      else if (m.error) reject(new Error(m.error));
      else progress(m.message!, m.fraction!);
    });
    w.on('error', reject);
    w.on('exit', (code) => reject(new Error(`The catalogue worker stopped unexpectedly (code ${code})`)));
  });
}

export const catalogReady = () => !!get('SELECT 1 FROM catalog_state');
