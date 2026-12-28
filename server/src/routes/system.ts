import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { getInstance, testInstance, type Instance } from '../arr.ts';
import { AppError, requireAdmin, requireUser } from '../auth.ts';
import { exportUser, listBackups } from '../backup.ts';
import { catalogReady } from '../catalog/index.ts';
import { config, dirs } from '../config.ts';
import { encrypt, randomToken } from '../crypto.ts';
import { addChart, chartOverview, refreshChart, removeChart, restoreChart } from '../charts.ts';
import { all, get, run } from '../db.ts';
import * as imports from '../importers/index.ts';
import { pollDevice, startDevice } from '../importers/trakt.ts';
import { enqueue, isScheduled, publicJob, schedules, type Job } from '../jobs.ts';
import { errText } from '../log.ts';
import { discover } from '../oidc.ts';
import { rereadJellyfin, syncJellyfinAccounts, testJellyfin } from '../jellyfin.ts';
import { dismissMissed, missedPlays, type MediaServer } from '../missed.ts';
import { pictureUse, reopenPictures } from '../pictures.ts';
import { checkPin, rereadPlex, startPin, syncAccounts, testPlex } from '../plex.ts';
import { applyRestore, cancelRestore, checkBackup } from '../restore.ts';
import { getSettings, saveSettings } from '../settings.ts';
import { testTmdb, testTvdb } from '../sources.ts';
import { chooseAgain } from '../suggest.ts';
import { idOf, parse } from './util.ts';

/** Secrets are write-only: the interface learns that one is set, never its value. */
const mask = <T extends object>(o: T, ...keys: (keyof T)[]) => Object.fromEntries(Object.entries(o).map(([k, v]) => (keys.includes(k as keyof T) ? [`has${k[0]!.toUpperCase()}${k.slice(1)}`, !!v] : [k, v])));
const Url = z.url({ protocol: /^https?$/, message: 'Enter a full address, such as http://192.168.1.10:8989' });

const ArrBody = z.object({
  type: z.enum(['sonarr', 'radarr']), name: z.string().trim().min(1).max(60), url: Url, webUrl: Url.or(z.literal('')).default(''), apiKey: z.string().max(200).optional(),
  qualityProfileId: z.number().int().nullable().default(null), rootFolder: z.string().max(500).nullable().default(null), monitored: z.boolean().default(true),
  searchOnAdd: z.boolean().default(false), minimumAvailability: z.enum(['announced', 'inCinemas', 'released']).default('released'), tags: z.array(z.number().int()).max(50).default([]), enabled: z.boolean().default(true),
});

export default async function (app: FastifyInstance) {
  const admin = { preHandler: requireAdmin };
  const user = { preHandler: requireUser };

  // ---- Imports and export ----
  app.post('/imports', user, async (req) => {
    const file = await req.file();
    if (!file) throw new AppError(400, 'Choose a file to import');
    return imports.startFileImport(req.user!.id, path.basename(file.filename || 'upload'), await file.toBuffer(), { ratingsAsWatched: (req.query as any).ratingsAsWatched !== 'false' });
  });
  app.get('/imports', user, async (req) => imports.listImports(req.user!.id));
  app.get('/imports/:id', user, async (req) => imports.publicImport(imports.getImport(idOf(req.params), req.user!.id)));
  app.get('/imports/:id/matches', user, async (req) => {
    const q = parse(z.object({ show: z.enum(['check', 'all']).default('check'), page: z.coerce.number().int().min(1).default(1) }), req.query);
    return imports.matches(idOf(req.params), req.user!.id, q.show, q.page, 50);
  });
  app.put('/imports/:id/matches/:index', user, async (req) => {
    const index = Number((req.params as { index: string }).index);
    imports.choose(idOf(req.params), req.user!.id, index, parse(z.object({ titleId: z.number().int().positive().nullable().optional() }), req.body).titleId);
    return { ok: true };
  });
  app.post('/imports/:id/apply', user, async (req) => imports.apply(idOf(req.params), req.user!.id));
  app.post('/imports/:id/undo', user, async (req) => imports.undo(idOf(req.params), req.user!.id));
  app.delete('/imports/:id', user, async (req) => { imports.discard(idOf(req.params), req.user!.id); return { ok: true }; });
  app.post('/imports/trakt/start', user, async () => startDevice());
  app.post('/imports/trakt/poll', user, async (req) => {
    const token = await pollDevice(parse(z.object({ deviceCode: z.string().max(200) }), req.body).deviceCode);
    if (!token) return { ready: false };
    return { ready: true, import: imports.startTraktImport(req.user!.id, encrypt(token)) };
  });
  app.get('/export.json', user, async (req, reply) => reply.header('Content-Disposition', 'attachment; filename="curatarr-export.json"').send(exportUser(req.user!.id)));
  app.get('/features', user, async (req) => ({ trakt: !!getSettings('trakt').clientId && !!getSettings('trakt').clientSecret, instances: req.user!.role === 'admin' ? all('SELECT id, name, type FROM arr_instances WHERE enabled = 1') : [] }));

  // ---- Popular lists ----
  const ChartKey = z.object({ key: z.string().max(120) });
  app.get('/charts', admin, async () => chartOverview());
  app.post('/charts', admin, async (req) => {
    const b = parse(z.object({ kind: z.enum(['movie', 'show']), name: z.string().trim().min(1, 'Give the list a name').max(100), address: z.url({ protocol: /^https?$/, error: 'Enter a full address, starting with https://' }) }), req.body);
    try { return await addChart(b.kind, b.name, b.address); } catch (e) { throw e instanceof AppError ? e : new AppError(400, errText(e)); }
  });
  app.post('/charts/refresh', admin, async (req) => { const { key } = parse(ChartKey, req.body); try { await refreshChart(key); } catch (e) { throw e instanceof AppError ? e : new AppError(502, errText(e)); } return { ok: true }; });
  app.post('/charts/remove', admin, async (req) => { removeChart(parse(ChartKey, req.body).key); return { ok: true }; });
  app.post('/charts/restore', admin, async (req) => { restoreChart(parse(ChartKey, req.body).key); enqueue('charts'); return { ok: true }; });

  // ---- Jobs ----
  app.get('/jobs', admin, async () => ({ schedules: schedules(), recent: all<Job>('SELECT * FROM jobs ORDER BY id DESC LIMIT 30').map(publicJob) }));
  app.post('/jobs/:type/run', admin, async (req) => {
    const { type } = req.params as { type: string };
    if (!isScheduled(type)) throw new AppError(404, 'No such job');
    if (type === 'suggestions') chooseAgain();
    return publicJob(enqueue(type));
  });
  app.get('/system', admin, async () => ({
    version: config.version, dataDir: config.dataDir, titles: get<{ n: number }>('SELECT count(*) n FROM titles')!.n, users: get<{ n: number }>('SELECT count(*) n FROM users')!.n,
    databaseBytes: fs.statSync(path.join(config.dataDir, 'curatarr.db')).size, backups: listBackups(), pictures: pictureUse(),
  }));
  // Restoring takes two steps: look inside a backup, then replace everything with it.
  app.post('/restore/check', admin, async (req) => {
    if (!req.isMultipart()) return checkBackup(parse(z.object({ name: z.string().max(100) }), req.body));
    const f = await req.file({ limits: { fileSize: 4 * 1024 ** 3 }, throwFileSizeLimit: false });
    if (!f) throw new AppError(400, 'Choose a backup file');
    return checkBackup({ stream: f.file });
  });
  app.post('/restore/apply', admin, async (req) => applyRestore(parse(z.object({ id: z.string().max(40) }), req.body).id));
  app.delete('/restore', admin, async () => { cancelRestore(); return { ok: true }; });
  app.get('/backups/:name', admin, async (req, reply) => {
    const hit = listBackups().find((b) => b.name === (req.params as any).name);
    if (!hit) throw new AppError(404, 'That backup does not exist');
    return reply.type('application/octet-stream').header('Content-Disposition', `attachment; filename="${hit.name}"`).send(fs.createReadStream(path.join(dirs().backups, hit.name)));
  });

  // ---- Settings ----
  app.get('/settings', admin, async (req) => ({
    oidc: { ...mask(getSettings('oidc'), 'clientSecret'), fromEnvironment: Object.entries(config.oidc).filter(([, v]) => v !== undefined).map(([k]) => k), redirectUri: `${config.publicUrl ?? `${req.protocol}://${req.host}`}/api/v1/auth/oidc/callback` },
    tmdb: mask(getSettings('tmdb'), 'apiKey'), tvdb: mask(getSettings('tvdb'), 'apiKey', 'pin'), trakt: mask(getSettings('trakt'), 'clientSecret'), backups: getSettings('backups'), pictures: getSettings('pictures'),
  }));
  const Text = z.string().trim().max(1000);
  app.put('/settings/oidc', admin, async (req) => {
    const b = parse(z.object({ issuer: Text, clientId: Text, clientSecret: Text.optional(), name: Text.min(1), scopes: Text.min(1), autoCreate: z.boolean(), adminGroup: Text, allowedGroup: Text, disableLocalLogin: z.boolean() }).partial(), req.body);
    if (!b.clientSecret) delete b.clientSecret;
    const next = { ...getSettings('oidc'), ...b };
    if (next.issuer) {
      try { await discover(next); } catch (e) { throw new AppError(400, `Could not read the provider's configuration: ${errText(e)}`); }
    }
    if (b.disableLocalLogin && !get('SELECT 1 FROM identities i JOIN users u ON u.id = i.user_id WHERE u.role = ? AND u.disabled = 0', 'admin')) {
      throw new AppError(409, 'Link an administrator to single sign-on first, so you cannot lock yourself out');
    }
    saveSettings('oidc', b);
    return { ok: true };
  });
  // A key is tried before it is saved, so a typing mistake shows up here and not in a background job.
  const tried = async (p: Promise<unknown>) => { try { await p; } catch (e) { throw new AppError(400, errText(e)); } };
  const refetch = () => { run("UPDATE titles SET meta_refreshed_at = NULL WHERE kind = 'show' AND meta_refreshed_at IS NOT NULL"); enqueue('shows.refresh'); };
  app.put('/settings/tmdb', admin, async (req) => {
    const b = parse(z.object({ apiKey: Text }), req.body);
    if (b.apiKey) await tried(testTmdb(b.apiKey));
    saveSettings('tmdb', b);
    if (b.apiKey) { if (catalogReady()) { enqueue('titles.match'); enqueue('charts'); } refetch(); }
    return { ok: true };
  });
  app.put('/settings/tvdb', admin, async (req) => {
    const b = parse(z.object({ apiKey: Text, pin: Text.default('') }), req.body);
    if (b.apiKey) await tried(testTvdb(b.apiKey, b.pin));
    saveSettings('tvdb', b.apiKey ? b : { apiKey: '', pin: '' });
    if (b.apiKey) refetch();
    return { ok: true };
  });
  app.put('/settings/trakt', admin, async (req) => {
    const b = parse(z.object({ clientId: Text, clientSecret: Text.optional() }), req.body);
    if (!b.clientSecret && b.clientId) delete b.clientSecret;
    saveSettings('trakt', b);
    if (b.clientId && catalogReady()) enqueue('charts');
    return { ok: true };
  });
  app.put('/settings/backups', admin, async (req) => { saveSettings('backups', parse(z.object({ keep: z.number().int().min(1).max(365) }), req.body)); return { ok: true }; });
  app.put('/settings/pictures', admin, async (req) => {
    saveSettings('pictures', parse(z.object({ limitGb: z.number().min(0.5, 'Use at least 0.5 GB').max(10_000).nullable() }), req.body));
    reopenPictures();
    return pictureUse();
  });

  // ---- Sonarr and Radarr ----
  const view = (i: Instance) => ({
    id: i.id, type: i.type, name: i.name, url: i.url, webUrl: i.web_url, qualityProfileId: i.quality_profile_id, rootFolder: i.root_folder, monitored: !!i.monitored, searchOnAdd: !!i.search_on_add,
    minimumAvailability: i.minimum_availability, tags: JSON.parse(i.tags), enabled: !!i.enabled, syncedAt: i.synced_at, error: i.error, library: get<{ n: number }>('SELECT count(*) n FROM arr_library WHERE instance_id = ?', i.id)!.n,
  });
  app.get('/arr', admin, async () => all<Instance>('SELECT * FROM arr_instances ORDER BY id').map(view));
  app.post('/arr/test', admin, async (req) => {
    const b = parse(z.object({ id: z.number().int().optional(), type: z.enum(['sonarr', 'radarr']), url: Url, apiKey: z.string().max(200).optional() }), req.body);
    const saved = b.id && !b.apiKey ? getInstance(b.id) : undefined;
    // A stored key only goes to the address it was saved for.
    if (!b.apiKey && (!saved || saved.url !== b.url)) throw new AppError(400, 'Enter the API key');
    return testInstance({ type: b.type, url: b.url, api_key: b.apiKey ? encrypt(b.apiKey.trim()) : saved!.api_key });
  });
  app.post('/arr', admin, async (req) => {
    const b = parse(ArrBody, req.body);
    if (!b.apiKey) throw new AppError(400, 'Enter the API key');
    const key = encrypt(b.apiKey.trim());
    await testInstance({ type: b.type, url: b.url, api_key: key });
    const r = run('INSERT INTO arr_instances (type, name, url, web_url, api_key, quality_profile_id, root_folder, monitored, search_on_add, minimum_availability, tags, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      b.type, b.name, b.url, b.webUrl, key, b.qualityProfileId, b.rootFolder, +b.monitored, +b.searchOnAdd, b.minimumAvailability, JSON.stringify(b.tags), +b.enabled);
    enqueue('arr.sync');
    return view(getInstance(Number(r.lastInsertRowid)));
  });
  app.put('/arr/:id', admin, async (req) => {
    const i = getInstance(idOf(req.params));
    const b = parse(ArrBody, { ...(req.body as object), type: i.type });
    if (b.url !== i.url && !b.apiKey) throw new AppError(400, 'Enter the API key again when changing the address');
    const key = b.apiKey ? encrypt(b.apiKey.trim()) : i.api_key;
    if (b.enabled) await testInstance({ type: i.type, url: b.url, api_key: key });
    run('UPDATE arr_instances SET name = ?, url = ?, web_url = ?, api_key = ?, quality_profile_id = ?, root_folder = ?, monitored = ?, search_on_add = ?, minimum_availability = ?, tags = ?, enabled = ?, error = NULL WHERE id = ?',
      b.name, b.url, b.webUrl, key, b.qualityProfileId, b.rootFolder, +b.monitored, +b.searchOnAdd, b.minimumAvailability, JSON.stringify(b.tags), +b.enabled, i.id);
    return view(getInstance(i.id));
  });
  app.delete('/arr/:id', admin, async (req) => { run('DELETE FROM arr_instances WHERE id = ?', getInstance(idOf(req.params)).id); return { ok: true }; });

  // ---- Plex ----
  app.get('/plex', admin, async (req) => {
    const s = getSettings('plex');
    const last = get<Job>("SELECT * FROM jobs WHERE type = 'plex.sync' ORDER BY id DESC LIMIT 1");
    return { url: s.url, from: s.from ? new Date(s.from * 1000).toISOString() : null, sync: publicJob(last), missed: missedPlays('plex'), connected: !!(s.url && s.token), webhookUrl: s.webhookToken && `${config.publicUrl ?? `${req.protocol}://${req.host}`}/api/v1/webhooks/plex/${s.webhookToken}`, accounts: all('SELECT account_id id, name, user_id userId FROM plex_accounts ORDER BY account_id') };
  });
  app.post('/plex/pin', admin, async () => startPin());
  app.get('/plex/pin/:id', admin, async (req) => checkPin(idOf(req.params)));
  app.put('/plex', admin, async (req) => {
    const b = parse(z.object({ urls: z.array(Url).min(1).max(20), token: z.string().trim().min(1).max(500), history: z.enum(['all', 'new']).default('all') }), req.body);
    const tries = await Promise.allSettled(b.urls.map(async (url) => ({ url, info: await testPlex({ url, token: b.token }) })));
    const ok = tries.find((t) => t.status === 'fulfilled');
    if (!ok) throw new AppError(400, errText((tries[0] as PromiseRejectedResult).reason));
    const prev = getSettings('plex');
    saveSettings('plex', { url: ok.value.url, token: b.token, machineId: ok.value.info.machineId, webhookToken: prev.webhookToken || randomToken(18), from: b.history === 'new' ? Math.floor(Date.now() / 1000) : 0 });
    if (prev.machineId && prev.machineId !== ok.value.info.machineId) run('DELETE FROM plex_accounts');
    await syncAccounts(req.user!.id);
    rereadPlex();
    run('DELETE FROM plex_library');
    enqueue('plex.library');
    return { name: ok.value.info.name };
  });
  app.delete('/plex', admin, async () => { saveSettings('plex', { url: '', token: '', machineId: '', webhookToken: '', from: 0 }); run('DELETE FROM plex_accounts'); run('DELETE FROM plex_missed'); run('DELETE FROM plex_library'); rereadPlex(); return { ok: true }; });

  // ---- Jellyfin ----
  app.get('/jellyfin', admin, async () => {
    const s = getSettings('jellyfin');
    const last = get<Job>("SELECT * FROM jobs WHERE type = 'jellyfin.sync' ORDER BY id DESC LIMIT 1");
    return { url: s.url, webUrl: s.webUrl, from: s.from ? new Date(s.from * 1000).toISOString() : null, sync: publicJob(last), missed: missedPlays('jellyfin'), connected: !!(s.url && s.token), accounts: all('SELECT account_id id, name, user_id userId FROM jellyfin_accounts ORDER BY name COLLATE NOCASE') };
  });
  app.put('/jellyfin', admin, async (req) => {
    const b = parse(z.object({ url: Url, token: z.string().trim().min(1).max(500), history: z.enum(['all', 'new']).default('all') }), req.body);
    let info;
    try { info = await testJellyfin(b); } catch (e) { throw new AppError(400, errText(e)); }
    const prev = getSettings('jellyfin');
    saveSettings('jellyfin', { url: b.url, token: b.token, serverId: info.serverId, from: b.history === 'new' ? Math.floor(Date.now() / 1000) : 0 });
    const other = !!prev.serverId && prev.serverId !== info.serverId;
    if (other) run('DELETE FROM jellyfin_accounts');
    await syncJellyfinAccounts(req.user!);
    rereadJellyfin(other ? 'all' : []);
    run('DELETE FROM jellyfin_library');
    enqueue('jellyfin.library');
    return { name: info.name };
  });
  app.put('/jellyfin/links', admin, async (req) => { saveSettings('jellyfin', { webUrl: parse(z.object({ webUrl: Url.or(z.literal('')) }), req.body).webUrl }); return { ok: true }; });
  app.delete('/jellyfin', admin, async () => { saveSettings('jellyfin', { url: '', webUrl: '', token: '', serverId: '', from: 0 }); for (const t of ['accounts', 'missed', 'library']) run(`DELETE FROM jellyfin_${t}`); rereadJellyfin('all'); return { ok: true }; });

  // ---- Both ----
  for (const [server, name, id, again] of [['plex', 'Plex', z.number().int(), () => rereadPlex()], ['jellyfin', 'Jellyfin', z.string().max(100), rereadJellyfin]] as [MediaServer, string, z.ZodType<number | string>, (forget: string[]) => void][]) {
    app.put(`/${server}/accounts`, admin, async (req) => {
      const b = parse(z.object({ accounts: z.array(z.object({ id, userId: z.number().int().nullable() })).max(500) }), req.body);
      for (const a of b.accounts) {
        if (a.userId && !get('SELECT 1 FROM users WHERE id = ?', a.userId)) throw new AppError(400, 'That user does not exist');
        run(`UPDATE ${server}_accounts SET user_id = ? WHERE account_id = ?`, a.userId, a.id);
      }
      again(b.accounts.map((a) => String(a.id))); // so people matched just now get their past plays too
      return { ok: true };
    });
    app.put(`/${server}/missed`, admin, async (req) => {
      const b = parse(z.object({ type: z.enum(['movie', 'episode']), title: z.string().max(1000), dismissed: z.boolean() }), req.body);
      dismissMissed(server, b.type, b.title, b.dismissed);
      return { ok: true };
    });
    app.post(`/${server}/read`, admin, async (req) => {
      const b = parse(z.object({ everything: z.boolean().default(false) }), req.body ?? {});
      if (!getSettings(server).token) throw new AppError(400, `Connect ${name} first`);
      if (b.everything) saveSettings(server, { from: 0 });
      again([]);
      return { ok: true };
    });
  }
}
