import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { PERMISSIONS, can } from '@eyelevel/core';
import { memberships, users } from '@eyelevel/db';
import { auth } from '../app.ts';
import { HttpError } from '../errors.ts';
import { hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from '../auth/password.ts';
import { createSession, deleteSession, deleteUserSessions, SESSION_COOKIE } from '../auth/sessions.ts';
import { audit } from '../services/audit.ts';

const loginBody = z.object({
  email: z.string().trim().toLowerCase().max(200),
  password: z.string().max(200),
});

const passwordBody = z.object({
  current: z.string().max(200),
  next: z.string().min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`).max(200),
});

export async function authRoutes(app: FastifyInstance) {
  const secure = app.env.APP_URL.startsWith('https://');

  app.post(
    '/login',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const body = loginBody.parse(req.body);
      const [user] = await app.db.select().from(users).where(eq(users.email, body.email)).limit(1);
      const ok = await verifyPassword(body.password, user?.passwordHash);
      if (!user || !ok || user.disabledAt) throw new HttpError(401, 'Email or password is not right.', 'invalid_login');
      // EyeLevel only for now: a user belongs to one company. With more companies this becomes a picker.
      const [m] = await app.db.select().from(memberships).where(eq(memberships.userId, user.id)).orderBy(asc(memberships.createdAt)).limit(1);
      if (!m) throw new HttpError(403, 'This account is not part of any team.', 'no_membership');
      const s = await createSession(app.db, { userId: user.id, orgId: m.orgId, days: app.env.SESSION_DAYS, ip: req.ip, userAgent: req.headers['user-agent'] });
      await app.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      await audit(app.db, { orgId: m.orgId, userId: user.id, ip: req.ip }, 'auth.login', { type: 'user', id: user.id });
      reply.setCookie(SESSION_COOKIE, s.token, { httpOnly: true, sameSite: 'lax', secure, path: '/', expires: s.expiresAt });
      return { ok: true, mustChangePassword: user.mustChangePassword };
    },
  );

  app.post('/logout', async (req, reply) => {
    if (req.auth) await deleteSession(app.db, req.auth.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/me', async (req, reply) => {
    if (!req.auth) return reply.code(401).send({ error: 'unauthenticated', message: 'Please log in.' });
    const a = req.auth;
    return {
      user: { id: a.userId, email: a.email, name: a.name, mustChangePassword: a.mustChangePassword },
      org: { id: a.orgId, name: a.orgName },
      role: a.role,
      permissions: PERMISSIONS.filter((p) => can(a.role, p)),
    };
  });

  app.post(
    '/password',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (req) => {
      const a = auth(req);
      const body = passwordBody.parse(req.body);
      const [user] = await app.db.select().from(users).where(eq(users.id, a.userId));
      if (!(await verifyPassword(body.current, user?.passwordHash))) throw new HttpError(400, 'Your current password is not right.', 'invalid');
      if (body.current === body.next) throw new HttpError(400, 'Choose a password different from the current one.', 'invalid');
      await app.db.update(users).set({ passwordHash: await hashPassword(body.next), mustChangePassword: false }).where(eq(users.id, a.userId));
      await deleteUserSessions(app.db, a.userId, a.sessionId); // sign out other devices
      await audit(app.db, { orgId: a.orgId, userId: a.userId, ip: req.ip }, 'auth.password_changed', { type: 'user', id: a.userId });
      return { ok: true };
    },
  );
}
