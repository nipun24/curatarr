import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { kindOf, getInstance } from '../arr.ts';
import { AppError, requireAdmin, requireUser } from '../auth.ts';
import { randomToken } from '../crypto.ts';
import { all, get, now, run, tx } from '../db.ts';
import { appendToList } from '../importers/apply.ts';
import { checkReferences, contentsOf, countMatches, evaluate, explain, findInList, getList, itemsOf, refreshList, replaceItems, Rules, sources, type List } from '../lists.ts';
import { getTitle } from '../lookup.ts';
import { errText } from '../log.ts';
import { decorate } from './library.ts';
import { ensureCharts } from '../charts.ts';
import { idOf, parse } from './util.ts';

const Body = z.object({
  name: z.string().trim().min(1, 'Give the list a name').max(100), description: z.string().max(500).default(''), shared: z.boolean().default(false),
  mode: z.enum(['smart', 'static', 'remote']), kind: z.enum(['movie', 'show']), rules: Rules.optional(), url: z.url({ protocol: /^https?$/ }).optional(),
});

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireUser);
  const view = (l: List & { items?: number; owner?: string }, uid: number) => ({
    id: l.id, name: l.name, description: l.description, mode: l.mode, kind: l.kind, shared: !!l.shared, mine: l.user_id === uid, owner: l.owner,
    items: l.items ?? get<{ n: number }>('SELECT count(*) n FROM list_items WHERE list_id = ?', l.id)!.n, refreshedAt: l.refreshed_at, error: l.error,
    ...(l.user_id === uid ? { rules: l.rules ? JSON.parse(l.rules) : null, url: l.url, feedToken: l.feed_token } : {}),
  });
  const validate = (b: z.output<typeof Body>, uid: number, self?: number) => {
    if (b.mode === 'remote' && !b.url) throw new AppError(400, 'Enter the address of the list');
    if (b.mode === 'smart') {
      if (!b.rules) throw new AppError(400, 'A smart list needs rules');
      b.rules.kind = b.kind;
      checkReferences(b.rules, { id: uid }, self);
    }
  };

  /** From movies to shows or back. The new contents are read first, so a list never loses its titles to a source that is down. */
  const switchKind = async (l: List, b: z.output<typeof Body>) => {
    if (l.mode === 'static' && get('SELECT 1 FROM list_items WHERE list_id = ?', l.id)) throw new AppError(400, `Take the ${l.kind}s out of this list first`);
    const user = all<List>("SELECT * FROM lists WHERE mode = 'smart' AND id <> ?", l.id).find((x) => sources(JSON.parse(x.rules!)).includes(l.id));
    if (user) throw new AppError(400, `${user.user_id === l.user_id ? `\u201c${user.name}\u201d` : 'Another user\u2019s list'} is built from the ${l.kind}s in this list, so it cannot change`);
    const next: List = { ...l, kind: b.kind, rules: l.mode === 'smart' ? JSON.stringify(b.rules) : null, url: l.mode === 'remote' ? b.url! : null };
    let found: number[] = [];
    if (l.mode !== 'static') {
      try { found = await contentsOf(next); } catch (e) { throw new AppError(400, `Nothing was changed. ${errText(e)}`); }
      if (l.mode === 'remote' && !found.length) throw new AppError(400, `Nothing was changed, because no ${b.kind}s were found at that address`);
    }
    tx(() => {
      run('UPDATE lists SET name = ?, description = ?, kind = ?, rules = ?, url = ?, shared = ?, updated_at = ? WHERE id = ?', b.name, b.description, next.kind, next.rules, next.url, +b.shared, now(), l.id);
      run('DELETE FROM list_targets WHERE list_id = ?', l.id); // Radarr cannot take shows, nor Sonarr movies
      replaceItems(l.id, found);
    });
  };

  app.get('/lists', async (req) => {
    const uid = req.user!.id;
    const previews = (id: number) => all<{ id: number; title: string }>('SELECT t.id, t.title FROM list_items li JOIN titles t ON t.id = li.title_id WHERE li.list_id = ? ORDER BY li.position LIMIT 4', id);
    return all<List & { items: number; owner: string }>('SELECT l.*, u.display_name owner, (SELECT count(*) FROM list_items li WHERE li.list_id = l.id) items FROM lists l JOIN users u ON u.id = l.user_id WHERE l.user_id = ? OR l.shared = 1 ORDER BY l.user_id = ? DESC, l.name COLLATE NOCASE', uid, uid)
      .map((l) => ({ ...view(l, uid), preview: previews(l.id), targets: get<{ n: number }>('SELECT count(*) n FROM list_targets WHERE list_id = ?', l.id)!.n }));
  });
  app.post('/lists/preview', async (req) => {
    const r = parse(Rules, (req.body as any)?.rules);
    checkReferences(r, req.user!);
    await ensureCharts(r.charts);
    return { total: countMatches(r, req.user!.id), items: decorate(req.user!.id, evaluate(r, req.user!.id, Math.min(r.limit, 24))) };
  });
  /** Why a title does or does not fit: for a saved list, or for rules still being edited. */
  app.post('/lists/explain', async (req) => {
    const b = parse(z.object({ titleId: z.number().int(), listId: z.number().int().optional(), rules: z.unknown().optional() }), req.body);
    const t = getTitle(b.titleId);
    const l = b.listId ? getList(b.listId, req.user!, true) : undefined;
    if (l && l.mode !== 'smart') throw new AppError(400, 'Only smart lists have rules');
    const r = parse(Rules, l ? JSON.parse(l.rules!) : b.rules);
    checkReferences(r, req.user!, l?.id);
    await ensureCharts(r.charts);
    const reasons = explain(r, req.user!.id, t.id);
    const position = l && get<{ position: number }>('SELECT position FROM list_items WHERE list_id = ? AND title_id = ?', l.id, t.id)?.position;
    return { title: t.title, year: t.year, fits: reasons.every((x) => x.ok), reasons, sort: r.sort, limit: r.limit, position: position === undefined ? null : position + 1 };
  });
  app.post('/lists', async (req) => {
    const b = parse(Body, req.body);
    const uid = req.user!.id;
    validate(b, uid);
    const id = Number(run('INSERT INTO lists (user_id, name, description, mode, kind, rules, url, shared, feed_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      uid, b.name, b.description, b.mode, b.kind, b.mode === 'smart' ? JSON.stringify(b.rules) : null, b.mode === 'remote' ? b.url : null, +b.shared, randomToken(18), now(), now()).lastInsertRowid);
    // A source that is down should not lose the list. The error is stored and shown on it.
    if (b.mode !== 'static') await refreshList(getList(id, req.user!)).catch(() => {});
    return view(getList(id, req.user!), uid);
  });
  app.get('/lists/:id', async (req) => {
    const l = getList(idOf(req.params), req.user!);
    const { page, q } = parse(z.object({ page: z.coerce.number().int().min(1).default(1), q: z.string().trim().max(200).default('') }), req.query);
    const hits = q ? findInList(l.id, q, 120, (page - 1) * 120) : undefined;
    return {
      ...view(l, req.user!.id), titles: decorate(req.user!.id, hits?.titles ?? itemsOf(l.id, 120, (page - 1) * 120)), found: hits?.found ?? null,
      targets: req.user!.role === 'admin' ? all('SELECT lt.instance_id instanceId, lt.max_per_run maxPerRun, i.name FROM list_targets lt JOIN arr_instances i ON i.id = lt.instance_id WHERE lt.list_id = ?', l.id) : [],
    };
  });
  app.put('/lists/:id', async (req) => {
    const l = getList(idOf(req.params), req.user!, true);
    const b = parse(Body, { kind: l.kind, ...(req.body as object), mode: l.mode });
    validate(b, l.user_id, l.id);
    if (b.kind !== l.kind) { await switchKind(l, b); return view(getList(l.id, req.user!), req.user!.id); }
    run('UPDATE lists SET name = ?, description = ?, rules = ?, url = ?, shared = ?, updated_at = ? WHERE id = ?',
      b.name, b.description, l.mode === 'smart' ? JSON.stringify(b.rules) : null, l.mode === 'remote' ? b.url : null, +b.shared, now(), l.id);
    if (l.mode !== 'static') await refreshList(getList(l.id, req.user!)).catch(() => {});
    return view(getList(l.id, req.user!), req.user!.id);
  });
  app.delete('/lists/:id', async (req) => { run('DELETE FROM lists WHERE id = ?', getList(idOf(req.params), req.user!, true).id); return { ok: true }; });
  app.post('/lists/:id/refresh', async (req) => ({ items: await refreshList(getList(idOf(req.params), req.user!, true)) }));
  app.post('/lists/:id/feed-token', async (req) => {
    const feedToken = randomToken(18);
    run('UPDATE lists SET feed_token = ? WHERE id = ?', feedToken, getList(idOf(req.params), req.user!, true).id);
    return { feedToken };
  });
  const editable = (req: any) => {
    const l = getList(idOf(req.params), req.user!, true);
    if (l.mode !== 'static') throw new AppError(400, 'Only manual lists can be edited by hand');
    return l;
  };
  app.post('/lists/:id/items', async (req) => {
    const l = editable(req);
    const t = getTitle(parse(z.object({ titleId: z.number().int() }), req.body).titleId);
    if (t.kind !== l.kind) throw new AppError(400, `"${l.name}" holds ${l.kind}s only`);
    return { added: appendToList(l.id, t.id) > 0 };
  });
  app.delete('/lists/:id/items/:titleId', async (req) => { run('DELETE FROM list_items WHERE list_id = ? AND title_id = ?', editable(req).id, idOf(req.params, 'titleId')); return { ok: true }; });
  app.put('/lists/:id/targets', { preHandler: requireAdmin }, async (req) => {
    const l = getList(idOf(req.params), req.user!);
    const b = parse(z.object({ targets: z.array(z.object({ instanceId: z.number().int(), maxPerRun: z.number().int().min(1).max(500).default(25) })).max(20) }), req.body);
    tx(() => {
      run('DELETE FROM list_targets WHERE list_id = ?', l.id);
      for (const t of b.targets) {
        if (kindOf(getInstance(t.instanceId)) !== l.kind) throw new AppError(400, 'That instance does not handle this kind of list');
        run('INSERT INTO list_targets VALUES (?, ?, ?)', l.id, t.instanceId, t.maxPerRun);
      }
    });
    return { ok: true };
  });
  app.get('/lists/:id/export.csv', async (req, reply) => {
    const l = getList(idOf(req.params), req.user!);
    // Cells starting with these characters would run as formulas in a spreadsheet.
    const cell = (v: unknown) => { const s = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
    const body = ['title,year,type,imdb_id,tmdb_id,tvdb_id', ...itemsOf(l.id).map((t) => [t.title, t.year, t.kind, t.imdb_id, t.tmdb_id, t.tvdb_id].map(cell).join(','))].join('\n');
    return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="list-${l.id}.csv"`).send(body);
  });
}
