import { countChoices } from './ahead.ts';
import { buildApp } from './app.ts';
import { catalogReady } from './catalog/index.ts';
import { config, ensureDirs } from './config.ts';
import { loadKey } from './crypto.ts';
import { db, initDb } from './db.ts';
import { startJobs, stopJobs } from './jobs.ts';
import { errText, log } from './log.ts';
import { recoverRestore } from './restore.ts';
import { registerJobs } from './tasks.ts';

try {
  ensureDirs();
  loadKey();
  recoverRestore();
  initDb();
  registerJobs();
  const app = await buildApp();
  await app.listen({ port: config.port, host: config.host });
  log.info('Curatarr is running', { version: config.version, port: config.port, dataDir: config.dataDir });
  if (config.backgroundJobs) startJobs();
  setTimeout(() => { if (catalogReady()) void countChoices(); }, 2000).unref();

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    log.info('Shutting down', { signal });
    await Promise.all([app.close(), stopJobs()]);
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => log.error('Unhandled rejection', { error: errText(e) }));
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  log.error('Curatarr could not start', { error: errText(e), ...(code === 'EACCES' || code === 'SQLITE_CANTOPEN' ? { hint: `Check that ${config.dataDir} is writable by uid ${process.getuid?.()}` } : {}) });
  process.exit(1);
}
