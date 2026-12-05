// The team. Replaces the Recruiters tab (name, email, phone) and the /^akmal/ "who is the admin" rule.
import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { canAssignRole, normalizePhone, ROLES } from '@eyelevel/core';
import { memberships, users } from '@eyelevel/db';
import { actorOf, auth, requirePermission } from '../app.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { hashPassword, temporaryPassword } from '../auth/password.ts';
import { deleteUserSessions } from '../auth/sessions.ts';
import { audit } from '../services/audit.ts';

const inviteBody = z.object({
  email: z.string().trim().toLowerCase().email(),
  name: z.string().trim().min(1).max(120),
  role: z.enum(ROLES),
  phone: z.string().max(30).default(''),
  ccOnInterviews: z.boolean().default(false),
});

const patchBody = z
  .object({
    role: z.enum(ROLES),
    phone: z.string().max(30),
    ccOnInterviews: z.boolean(),
    /** Disabled = cannot log in and gets no emails; their candidates and history stay. */
    disabled: z.boolean(),
  })
  .partial();

export async function memberRoutes(app: FastifyInstance) {
  const list = (orgId: string) =>
    app.db
      .select({
        id: memberships.id,
        userId: users.id,
        name: users.name,
        email: users.email,
        role: memberships.role,
        phone: memberships.phone,
        ccOnInterviews: memberships.ccOnInterviews,
        lastLoginAt: users.lastLoginAt,
        disabled: users.disabledAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, orgId))
      .orderBy(asc(users.name));

  async function owners(orgId: string) {
    return app.db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.role, 'owner')));
  }

  app.get('/members', { preHandler: requirePermission('members.read') }, async (req) => list(auth(req).orgId));

  // Adds someone to the team. A new account gets a temporary password, shown once, to be changed at first login.
  // (Email invitations arrive with the email sender in phase 1.)
  app.post('/members', { preHandler: requirePermission('members.write') }, async (req, reply) => {
    const actor = actorOf(req);
    const body = inviteBody.parse(req.body);
    if (!canAssignRole(auth(req).role, body.role)) throw forbidden('Only an owner can add another owner.');
    const result = await app.db.transaction(async (tx) => {
      let [user] = await tx.select().from(users).where(eq(users.email, body.email));
      let tempPassword: string | null = null;
      if (!user) {
        tempPassword = temporaryPassword();
        [user] = await tx
          .insert(users)
          .values({ email: body.email, name: body.name, passwordHash: await hashPassword(tempPassword), mustChangePassword: true })
          .returning();
      }
      const [existing] = await tx.select().from(memberships).where(and(eq(memberships.orgId, actor.orgId), eq(memberships.userId, user!.id)));
      if (existing) throw conflict('This person is already on the team.');
      const [m] = await tx
        .insert(memberships)
        .values({ orgId: actor.orgId, userId: user!.id, role: body.role, phone: normalizePhone(body.phone) || null, ccOnInterviews: body.ccOnInterviews })
        .returning();
      await audit(tx, actor, 'member.added', { type: 'membership', id: m!.id }, null, { email: body.email, role: body.role });
      return { membershipId: m!.id, userId: user!.id, tempPassword };
    });
    return reply.code(201).send(result);
  });

  app.patch<{ Params: { id: string } }>('/members/:id', { preHandler: requirePermission('members.write') }, async (req) => {
    const actor = actorOf(req);
    const me = auth(req);
    const id = z.string().uuid().parse(req.params.id);
    const patch = patchBody.parse(req.body);
    const [before] = await app.db.select().from(memberships).where(and(eq(memberships.id, id), eq(memberships.orgId, actor.orgId)));
    if (!before) throw notFound('Team member not found');
    if (patch.role && patch.role !== before.role) {
      if (!canAssignRole(me.role, patch.role) || (before.role === 'owner' && me.role !== 'owner')) throw forbidden('Only an owner can change an owner.');
      if (before.role === 'owner' && (await owners(actor.orgId)).length === 1) throw badRequest('The team needs at least one owner.');
    }
    if (patch.disabled !== undefined) {
      if (before.userId === me.userId) throw badRequest('You cannot disable your own account.');
      if (before.role === 'owner' && me.role !== 'owner') throw forbidden('Only an owner can disable an owner.');
      const [u] = await app.db.select({ disabledAt: users.disabledAt }).from(users).where(eq(users.id, before.userId));
      await app.db.update(users).set({ disabledAt: patch.disabled ? new Date() : null }).where(eq(users.id, before.userId));
      if (patch.disabled) await deleteUserSessions(app.db, before.userId);
      await audit(app.db, actor, patch.disabled ? 'member.disabled' : 'member.enabled', { type: 'membership', id }, { disabled: !!u?.disabledAt }, { disabled: patch.disabled });
    }
    const set = {
      ...(patch.role ? { role: patch.role } : {}),
      ...(patch.phone !== undefined ? { phone: normalizePhone(patch.phone) || null } : {}),
      ...(patch.ccOnInterviews !== undefined ? { ccOnInterviews: patch.ccOnInterviews } : {}),
    };
    if (!Object.keys(set).length) {
      if (patch.disabled !== undefined) return before;
      throw badRequest('Nothing to change.');
    }
    const [row] = await app.db.update(memberships).set(set).where(eq(memberships.id, id)).returning();
    await audit(app.db, actor, 'member.updated', { type: 'membership', id }, before, row);
    return row;
  });

  app.delete<{ Params: { id: string } }>('/members/:id', { preHandler: requirePermission('members.write') }, async (req) => {
    const actor = actorOf(req);
    const me = auth(req);
    const id = z.string().uuid().parse(req.params.id);
    const [before] = await app.db.select().from(memberships).where(and(eq(memberships.id, id), eq(memberships.orgId, actor.orgId)));
    if (!before) throw notFound('Team member not found');
    if (before.role === 'owner' && me.role !== 'owner') throw forbidden('Only an owner can remove an owner.');
    if (before.role === 'owner' && (await owners(actor.orgId)).length === 1) throw badRequest('The team needs at least one owner.');
    await app.db.delete(memberships).where(eq(memberships.id, id));
    await deleteUserSessions(app.db, before.userId); // signed out at once
    await audit(app.db, actor, 'member.removed', { type: 'membership', id }, before, null);
    return { ok: true };
  });
}
