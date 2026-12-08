import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { can, StageTransitionError, type Permission } from '@eyelevel/core';
import type { Db } from '@eyelevel/db';
import { makeDeps, type Deps } from '@eyelevel/services';
import multipart from '@fastify/multipart';
import type { Env } from './env.ts';
import { HttpError } from './errors.ts';
import { lookupSession, SESSION_COOKIE, type AuthContext } from './auth/sessions.ts';
import type { Actor } from './services/audit.ts';
import { authRoutes } from './routes/auth.ts';
import { settingsRoutes } from './routes/settings.ts';
import { positionRoutes } from './routes/positions.ts';
import { memberRoutes } from './routes/members.ts';
import { applicationRoutes } from './routes/applications.ts';
import { candidateRoutes } from './routes/candidate.ts';
import { FORM_PATH, formRoutes } from './routes/form.ts';
import { integrationRoutes } from './routes/integrations.ts';
import { templateRoutes } from './routes/templates.ts';
import { aiRoutes } from './routes/ai.ts';
import { opsRoutes } from './routes/ops.ts';
import { interviewRoutes } from './routes/interviews.ts';
import { screeningRoutes } from './routes/screenings.ts';
import { staticRoutes } from './routes/static.ts';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
  interface FastifyInstance {
    db: Db;
    env: Env;
    deps: Deps;
  }
}

export interface AppDeps {
  db: Db;
  env: Env;
  logger?: boolean;
  /** Integrations, storage and clock. Tests pass fakes; by default they come from the environment. */
  deps?: Deps;
}

export async function buildApp({ db, env, logger = true, deps }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: logger ? { level: env.NODE_ENV === 'production' ? 'info' : 'debug', redact: ['req.headers.cookie', 'req.headers.authorization'] } : false,
    trustProxy: '127.0.0.1', // Apache/nginx on the same server; their X-Forwarded-For gives the real client IP
    bodyLimit: 256 * 1024,
  });
  app.decorate('db', db);
  app.decorate('env', env);
  app.decorate('deps', deps ?? makeDeps(db, env));
  app.decorateRequest('auth', null);

  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-site' } });
  await app.register(cookie);
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10 } });

  // Cross-site request check: a browser sends Origin on every POST/PUT/PATCH/DELETE. Together with
  // SameSite=Lax cookies and JSON-only bodies this stops another site from acting with a logged-in session.
  const allowed = new Set([new URL(env.APP_URL).origin, ...env.EXTRA_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)]);
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (req.url.split('?')[0] === FORM_PATH) return; // the website's apply form: its own origin list (routes/form.ts)
    const origin = req.headers.origin;
    if (origin && !allowed.has(origin)) return reply.code(403).send({ error: 'forbidden', message: 'Cross-site request refused.' });
  });

  app.addHook('onRequest', async (req) => {
    req.auth = await lookupSession(db, req.cookies[SESSION_COOKIE]);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'invalid',
        message: 'Some fields are not valid.',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
    if (err instanceof StageTransitionError) return reply.code(409).send({ error: 'invalid_transition', message: err.message });
    // a unique index said no (e.g. a job title that already exists); drizzle wraps the driver error in .cause
    const pgCode = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
    if (pgCode === '23505') return reply.code(409).send({ error: 'conflict', message: 'That already exists.' });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: 'request', message: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: 'server', message: 'Something went wrong. Please try again.' });
  });

  app.get('/healthz', async () => ({ ok: true }));

  await app.register(authRoutes, { prefix: '/v1/auth' });
  await app.register(settingsRoutes, { prefix: '/v1' });
  await app.register(positionRoutes, { prefix: '/v1' });
  await app.register(memberRoutes, { prefix: '/v1' });
  await app.register(applicationRoutes, { prefix: '/v1' });
  await app.register(candidateRoutes, { prefix: '/v1' });
  await app.register(formRoutes);
  await app.register(integrationRoutes, { prefix: '/v1' });
  await app.register(templateRoutes, { prefix: '/v1' });
  await app.register(aiRoutes, { prefix: '/v1' });
  await app.register(opsRoutes, { prefix: '/v1' });
  await app.register(interviewRoutes, { prefix: '/v1' });
  await app.register(screeningRoutes, { prefix: '/v1' });
  await app.register(staticRoutes);

  return app;
}

// ---------- helpers used by the routes ----------

/** preHandler: the request must come from a logged-in user who holds `permission`. */
export function requirePermission(permission?: Permission) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.auth) return reply.code(401).send({ error: 'unauthenticated', message: 'Please log in.' });
    // a new member with a temporary password may only change it
    if (req.auth.mustChangePassword) return reply.code(403).send({ error: 'password_change_required', message: 'Please set a new password first.' });
    if (permission && !can(req.auth.role, permission)) return reply.code(403).send({ error: 'forbidden', message: 'You do not have permission to do that.' });
  };
}

export function auth(req: FastifyRequest): AuthContext {
  if (!req.auth) throw new HttpError(401, 'Please log in.', 'unauthenticated');
  return req.auth;
}

export function actorOf(req: FastifyRequest): Actor {
  const a = auth(req);
  return { orgId: a.orgId, userId: a.userId, ip: req.ip };
}
