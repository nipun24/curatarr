import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { identify } from './auth.ts';
import { config } from './config.ts';
import { get } from './db.ts';
import { errText, log } from './log.ts';
import { HttpError } from './net.ts';
import { traffic } from './restore.ts';
import authRoutes from './routes/auth.ts';
import libraryRoutes from './routes/library.ts';
import listRoutes from './routes/lists.ts';
import publicRoutes from './routes/public.ts';
import systemRoutes from './routes/system.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = [path.join(here, '../web'), path.join(here, '../../dist/web')].find((d) => fs.existsSync(path.join(d, 'index.html')));

export async function buildApp() {
  const app = Fastify({ trustProxy: config.trustProxy as any, bodyLimit: 2 * 1024 * 1024, logger: false, routerOptions: { maxParamLength: 200 } });
  await app.register(helmet, {
    contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", "'unsafe-inline'"], fontSrc: ["'self'", 'data:'], objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"] } },
    // Many installs use plain http on a home network, where these headers break things or have no effect.
    strictTransportSecurity: !!config.publicUrl?.startsWith('https:'), crossOriginOpenerPolicy: false, crossOriginResourcePolicy: { policy: 'same-origin' }, originAgentCluster: false,
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: 1200, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: 150 * 1024 * 1024, files: 1, fields: 20, fieldSize: 2 * 1024 * 1024 } });

  // While a backup is being restored, only pages and the health check are answered.
  app.addHook('onRequest', async (req, reply) => {
    if (!/^\/(api|feeds)\//.test(req.url)) return;
    if (traffic.closed) return reply.code(503).header('Retry-After', '10').send({ error: 'A backup is being restored. Try again in a moment.' });
    traffic.open++;
    reply.raw.once('close', () => { traffic.open--; });
  });
  app.decorateRequest('user', null);
  app.decorateRequest('viaApiKey', false);
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    const who = identify(req);
    req.user = who.user;
    req.viaApiKey = who.viaApiKey;
    // Cross-site request protection, on top of SameSite cookies. API keys are never sent by a browser on its own.
    const origin = req.headers.origin;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && !who.viaApiKey && !req.url.startsWith('/api/v1/webhooks/')) {
      const allowed = [req.host, config.publicUrl && new URL(config.publicUrl).host];
      let host = '';
      try { host = new URL(origin).host; } catch { /* "null" origin */ }
      if (!allowed.includes(host)) return reply.code(403).send({ error: 'This request came from another site. If you use a reverse proxy, set PUBLIC_URL to the address you open.' });
    }
  });
  app.setErrorHandler((err: any, req, reply) => {
    // Failures of other servers are reported as 502, so a 401 from Sonarr does not look like being signed out here.
    const status = err instanceof HttpError ? 502 : (err.status ?? err.statusCode ?? 500);
    if (status >= 500 && !(err instanceof HttpError)) {
      log.error('Request failed', { method: req.method, url: req.routeOptions.url, error: errText(err), stack: err.stack });
      return reply.code(status).send({ error: 'Something went wrong. The server log has the details.' });
    }
    const message = err.code === 'FST_REQ_FILE_TOO_LARGE' ? 'The file is larger than 150 MB' : status === 429 ? 'Too many attempts. Wait a few minutes and try again.' : errText(err);
    return reply.code(status).send({ error: message });
  });

  app.get('/healthz', { config: { rateLimit: false } }, async () => { get('SELECT 1'); return { status: 'ok', version: config.version }; });
  for (const r of [authRoutes, libraryRoutes, listRoutes, systemRoutes]) await app.register(r, { prefix: '/api/v1' });
  await app.register(publicRoutes);

  if (webDir) await app.register(fastifyStatic, { root: webDir, index: false, wildcard: false, setHeaders: (res, file) => { res.header('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'); } });
  const index = webDir ? fs.readFileSync(path.join(webDir, 'index.html'), 'utf8') : undefined;
  app.setNotFoundHandler((req, reply) => {
    if (index && (req.method === 'GET' || req.method === 'HEAD') && !/^\/(api|feeds|assets)\//.test(req.url)) return reply.type('text/html').header('Cache-Control', 'no-cache').send(index);
    return reply.code(404).send({ error: 'Not found' });
  });
  return app;
}
