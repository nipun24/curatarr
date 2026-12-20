import { parentPort, workerData } from 'node:worker_threads';
import { openDb } from '../db.ts';
import { refreshCatalog, type RefreshOptions } from './refresh.ts';

// Runs apart from the web server: parsing a gigabyte of text would otherwise freeze every request.
const { dbFile, options } = workerData as { dbFile: string; options: RefreshOptions };
const db = openDb(dbFile);
try {
  const result = await refreshCatalog(db, options, (message, fraction) => parentPort!.postMessage({ message, fraction }));
  parentPort!.postMessage({ result });
} catch (e) {
  parentPort!.postMessage({ error: (e as Error).message });
} finally {
  db.close();
}
