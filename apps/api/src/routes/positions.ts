// Jobs the company hires for. Replaces lib/roles.txt and the role questions in lib/talk.js.
import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { memberships, positions } from '@eyelevel/db';
import { actorOf, auth, requirePermission } from '../app.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { audit } from '../services/audit.ts';

const fields = {
  title: z.string().trim().min(2).max(120),
  description: z.string().max(20_000),
  mustHaves: z.string().max(1000),
  matchKeywords: z.array(z.string().trim().min(2).max(60)).max(30),
  cutoffScore: z.number().int().min(1).max(10).nullable(),
  bringLaptop: z.boolean(),
  screeningEnabled: z.boolean(),
  screeningQuestion: z.string().max(400),
  ownerUserId: z.string().uuid().nullable(),
  status: z.enum(['draft', 'open', 'closed']),
};

const createBody = z.object({
  ...fields,
  description: fields.description.default(''),
  mustHaves: fields.mustHaves.default(''),
  matchKeywords: fields.matchKeywords.default([]),
  cutoffScore: fields.cutoffScore.default(null),
  bringLaptop: fields.bringLaptop.default(true),
  screeningEnabled: fields.screeningEnabled.default(true),
  screeningQuestion: fields.screeningQuestion.default(''),
  ownerUserId: fields.ownerUserId.default(null),
  status: fields.status.default('open'),
});

// no defaults here: a field left out of an edit keeps its value
const patchBody = z.object(fields).partial();

export async function positionRoutes(app: FastifyInstance) {
  async function assertMember(orgId: string, userId: string | null | undefined) {
    if (!userId) return;
    const [m] = await app.db.select().from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
    if (!m) throw badRequest('The job owner must be a member of the team.');
  }

  app.get('/positions', { preHandler: requirePermission('positions.read') }, async (req) =>
    app.db.select().from(positions).where(eq(positions.orgId, auth(req).orgId)).orderBy(asc(positions.title)),
  );

  app.post('/positions', { preHandler: requirePermission('positions.write') }, async (req, reply) => {
    const actor = actorOf(req);
    const body = createBody.parse(req.body);
    await assertMember(actor.orgId, body.ownerUserId);
    const [dup] = await app.db.select({ id: positions.id }).from(positions).where(and(eq(positions.orgId, actor.orgId), eq(positions.title, body.title)));
    if (dup) throw conflict('A job with this title already exists.');
    const [row] = await app.db.insert(positions).values({ ...body, orgId: actor.orgId }).returning();
    await audit(app.db, actor, 'position.created', { type: 'position', id: row!.id }, null, row);
    return reply.code(201).send(row);
  });

  app.patch<{ Params: { id: string } }>('/positions/:id', { preHandler: requirePermission('positions.write') }, async (req) => {
    const actor = actorOf(req);
    const patch = patchBody.parse(req.body);
    if (!Object.keys(patch).length) throw badRequest('Nothing to change.');
    await assertMember(actor.orgId, patch.ownerUserId);
    const id = z.string().uuid().parse(req.params.id);
    const [before] = await app.db.select().from(positions).where(and(eq(positions.id, id), eq(positions.orgId, actor.orgId)));
    if (!before) throw notFound('Job not found');
    const [row] = await app.db.update(positions).set({ ...patch, updatedAt: new Date() }).where(eq(positions.id, id)).returning();
    await audit(app.db, actor, 'position.updated', { type: 'position', id }, before, row);
    return row;
  });
}
