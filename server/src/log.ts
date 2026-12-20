import { config } from './config.ts';

const levels = ['debug', 'info', 'warn', 'error'] as const;
type Level = (typeof levels)[number];
const write = (level: Level, msg: string, extra?: Record<string, unknown>) => {
  const min = levels.indexOf(config.logLevel as Level);
  if (config.logLevel === 'silent' || levels.indexOf(level) < (min < 0 ? 1 : min)) return;
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), level, msg, ...extra }) + '\n');
};
export const log = {
  debug: (m: string, e?: Record<string, unknown>) => write('debug', m, e),
  info: (m: string, e?: Record<string, unknown>) => write('info', m, e),
  warn: (m: string, e?: Record<string, unknown>) => write('warn', m, e),
  error: (m: string, e?: Record<string, unknown>) => write('error', m, e),
};
export const errText = (e: unknown): string => {
  if (!(e instanceof Error)) return String(e);
  const cause = e.cause instanceof Error ? e.cause.message : '';
  return cause && !e.message.includes(cause) ? `${e.message}: ${cause}` : e.message;
};
