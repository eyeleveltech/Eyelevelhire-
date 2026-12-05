// Pages served by the API process: the candidate page (/c/<token>), the logo, and the admin app (/admin).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, '..', '..', 'public');
const DEFAULT_ADMIN = path.join(here, '..', '..', '..', 'admin', 'dist');

export async function staticRoutes(app: FastifyInstance) {
  const candidatePage = readFileSync(path.join(PUBLIC, 'candidate.html'));
  const logo = readFileSync(path.join(PUBLIC, 'eyelevel-logo.png'));

  app.get('/c/:token', async (_req, reply) =>
    reply
      .header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'no-referrer') // the token is in the URL: never pass it on to other sites
      .header('X-Robots-Tag', 'noindex')
      .type('text/html; charset=utf-8')
      .send(candidatePage),
  );
  app.get('/eyelevel-logo.png', async (_req, reply) => reply.header('Cache-Control', 'public, max-age=86400').type('image/png').send(logo));

  const adminDir = app.env.ADMIN_DIST ? path.resolve(app.env.ADMIN_DIST) : DEFAULT_ADMIN;
  if (existsSync(path.join(adminDir, 'index.html'))) {
    const index = readFileSync(path.join(adminDir, 'index.html'));
    await app.register(fastifyStatic, { root: adminDir, prefix: '/admin/', index: false, wildcard: false, maxAge: '1h' });
    // the admin app routes in the browser: any /admin/... path that is not a file gets index.html
    const spa = async (_req: unknown, reply: import('fastify').FastifyReply) => reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(index);
    app.get('/admin', spa);
    app.get('/admin/*', spa);
    app.get('/', async (_req, reply) => reply.redirect('/admin/'));
  } else {
    app.get('/', async () => ({ ok: true, admin: 'not built: run pnpm --filter @eyelevel/admin build' }));
  }
}
