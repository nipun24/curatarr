import { AppError } from './auth.ts';
import { get } from './db.ts';
import type { Title } from './titles.ts';

export function getTitle(id: number): Title {
  const t = get<Title>('SELECT * FROM titles WHERE id = ?', id);
  if (!t) throw new AppError(404, 'That title is not in the catalogue');
  return t;
}
