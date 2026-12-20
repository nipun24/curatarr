import type { z } from 'zod';
import { AppError } from '../auth.ts';

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const i = r.error.issues[0]!;
  throw new AppError(400, `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`);
}
export const idOf = (p: unknown, key = 'id') => {
  const n = Number((p as Record<string, string>)[key]);
  if (!Number.isInteger(n) || n < 1) throw new AppError(400, 'Invalid ID');
  return n;
};
