import { parentPort, workerData } from 'node:worker_threads';
import { openDb } from '../db.ts';
import { refreshCatalog, type RefreshOptions } from './refresh.ts';

// Runs apart from the web server: parsing a gigabyte of text would otherwise freeze every request.
const { dbFile, options, writers } = workerData as { dbFile: string; options: RefreshOptions; writers: Int32Array };
const db = openDb(dbFile);
db.pragma('wal_autocheckpoint = 16000'); // 64 MB. The usual 4 MB means copying the same pages over and over during a build.
/** Lets the web server write first. Its requests would otherwise keep missing the short gaps between batches. */
const giveWay = () => { for (let n; (n = Atomics.load(writers, 0)) > 0;) Atomics.wait(writers, 0, n, 1000); };
try {
  const result = await refreshCatalog(db, options, (message, fraction) => parentPort!.postMessage({ message, fraction }), giveWay);
  parentPort!.postMessage({ result });
} catch (e) {
  parentPort!.postMessage({ error: (e as Error).message });
} finally {
  db.close();
}
