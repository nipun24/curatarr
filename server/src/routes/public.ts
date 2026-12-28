import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { AppError, baseUrl, type User } from '../auth.ts';
import { calendarFile } from '../calendar.ts';
import { get } from '../db.ts';
import { radarrFeed, sonarrFeed, type List } from '../lists.ts';
import { handleWebhook } from '../plex.ts';
import { getSettings } from '../settings.ts';

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Endpoints other programs call. The long random token in the address is the credential. */
export default async function (app: FastifyInstance) {
  const feed = (token: string, kind: 'movie' | 'show') => {
    const l = get<List>('SELECT * FROM lists WHERE feed_token = ?', token);
    if (!l) throw new AppError(404, 'No such feed');
    if (l.kind !== kind) throw new AppError(400, `This list holds ${l.kind}s. Use the ${l.kind === 'movie' ? 'Radarr' : 'Sonarr'} address.`);
    return l.id;
  };
  app.get('/feeds/:token/radarr.json', async (req) => radarrFeed(feed((req.params as any).token, 'movie')));
  app.get('/feeds/:token/sonarr.json', async (req) => sonarrFeed(feed((req.params as any).token, 'show')));

  app.get('/feeds/:token/calendar.ics', async (req, reply) => {
    const u = get<User>('SELECT * FROM users WHERE calendar_token = ? AND disabled = 0', (req.params as any).token);
    if (!u) throw new AppError(404, 'No such calendar');
    return reply.type('text/calendar; charset=utf-8').header('Cache-Control', 'no-cache').send(calendarFile(u.id, baseUrl(req)));
  });

  app.post('/api/v1/webhooks/plex/:token', async (req) => {
    const want = getSettings('plex').webhookToken;
    if (!want || !same(want, (req.params as any).token)) throw new AppError(404, 'Not found');
    let payload: unknown; // text, or already an object when the part is labelled as JSON
    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file') part.file.resume(); // Plex attaches a thumbnail
        else if (part.fieldname === 'payload') payload = part.value;
      }
    }
    let body: any;
    try { body = typeof payload === 'string' ? JSON.parse(payload) : payload ?? req.body; } catch { throw new AppError(400, 'The payload is not valid JSON'); }
    return { result: await handleWebhook(body ?? {}) };
  });
}
