// Interviews: the schedule, booking on a candidate's behalf, cancelling, no-shows, handing an interview to someone
// else, and the interviewer's feedback.
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gte, lt } from 'drizzle-orm';
import { z } from 'zod';
import { applications, bookings, candidates, interviewFeedback, users } from '@eyelevel/db';
import { bookSlot, cancelBooking, loadApp, reassignInterviewer } from '@eyelevel/services';
import { actorOf, auth, requirePermission } from '../app.ts';
import { audit } from '../services/audit.ts';
import { badRequest, notFound } from '../errors.ts';
import { applicationScope, assertVisible } from '../services/visibility.ts';

const DAY = 86_400_000;
const idParam = (p: unknown) => z.string().uuid().parse((p as { id?: string }).id);

export async function interviewRoutes(app: FastifyInstance) {
  const deps = app.deps;
  const db = app.db;

  app.get('/interviews', { preHandler: requirePermission('applications.read') }, async (req) => {
    const a = auth(req);
    const q = z
      .object({
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
        mine: z.enum(['1', '0']).optional(),
        status: z.enum(['booked', 'cancelled', 'completed', 'no_show']).optional(),
      })
      .parse(req.query);
    const from = q.from ?? new Date(deps.now().getTime() - DAY);
    const to = q.to ?? new Date(from.getTime() + 30 * DAY);
    const onlyMine = a.role === 'interviewer' || q.mine === '1';
    return db
      .select({
        id: bookings.id,
        applicationId: bookings.applicationId,
        slotKey: bookings.slotKey,
        startsAt: bookings.startsAt,
        endsAt: bookings.endsAt,
        status: bookings.status,
        location: bookings.location,
        contactName: bookings.contactName,
        contactEmail: bookings.contactEmail,
        contactPhone: bookings.contactPhone,
        interviewerUserId: bookings.interviewerUserId,
        interviewer: users.name,
        role: applications.roleApplied,
        stage: applications.stage,
        candidate: candidates.name,
      })
      .from(bookings)
      .innerJoin(applications, eq(applications.id, bookings.applicationId))
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .leftJoin(users, eq(users.id, bookings.interviewerUserId))
      .where(
        and(
          eq(bookings.orgId, a.orgId),
          gte(bookings.startsAt, from),
          lt(bookings.startsAt, to),
          q.status ? eq(bookings.status, q.status) : undefined,
          onlyMine ? eq(bookings.interviewerUserId, a.userId) : undefined,
          a.role === 'recruiter' ? applicationScope(db, a) : undefined,
        ),
      )
      .orderBy(asc(bookings.startsAt));
  });

  // A recruiter books (or moves) the interview for the candidate, e.g. after a phone call
  app.post<{ Params: { id: string } }>('/applications/:id/book', { preHandler: requirePermission('applications.write') }, async (req) => {
    const actor = actorOf(req);
    const id = idParam(req.params);
    const body = z.object({ key: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/) }).parse(req.body);
    await assertVisible(db, auth(req), id);
    const c = await loadApp(db, actor.orgId, id);
    if (!c) throw notFound('Application not found');
    const email = c.booking?.contactEmail || c.candidate.email;
    if (!email) throw badRequest('Add the candidate\'s email address first: the confirmation goes there.');
    const r = await bookSlot(deps, actor.orgId, id, { key: body.key, name: c.booking?.contactName || c.candidate.name, email, phone: c.booking?.contactPhone || c.candidate.phone || '' }, actor);
    if (!r.ok) throw badRequest(r.msg);
    return r;
  });

  app.post<{ Params: { id: string } }>('/interviews/:id/cancel', { preHandler: requirePermission('applications.write') }, async (req) => {
    const body = z.object({ status: z.enum(['cancelled', 'no_show']).default('cancelled') }).parse(req.body ?? {});
    await cancelBooking(deps, actorOf(req), idParam(req.params), { status: body.status });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/interviews/:id/reassign', { preHandler: requirePermission('applications.write') }, async (req) => {
    const body = z.object({ userId: z.string().uuid() }).parse(req.body);
    await reassignInterviewer(deps, actorOf(req), idParam(req.params), body.userId);
    return { ok: true };
  });

  async function visibleBooking(req: Parameters<typeof auth>[0], id: string) {
    const a = auth(req);
    const [b] = await db.select().from(bookings).where(and(eq(bookings.id, id), eq(bookings.orgId, a.orgId)));
    if (!b || (a.role === 'interviewer' && b.interviewerUserId !== a.userId)) throw notFound('Interview not found');
    return b;
  }

  app.get<{ Params: { id: string } }>('/interviews/:id/feedback', { preHandler: requirePermission('applications.read') }, async (req) => {
    const b = await visibleBooking(req, idParam(req.params));
    return db
      .select({ id: interviewFeedback.id, rating: interviewFeedback.rating, recommendation: interviewFeedback.recommendation, notes: interviewFeedback.notes, createdAt: interviewFeedback.createdAt, author: users.name })
      .from(interviewFeedback)
      .leftJoin(users, eq(users.id, interviewFeedback.userId))
      .where(eq(interviewFeedback.bookingId, b.id))
      .orderBy(desc(interviewFeedback.createdAt));
  });

  app.post<{ Params: { id: string } }>('/interviews/:id/feedback', { preHandler: requirePermission('interviews.feedback') }, async (req, reply) => {
    const actor = actorOf(req);
    const b = await visibleBooking(req, idParam(req.params));
    const body = z
      .object({
        rating: z.number().int().min(1).max(5).nullable().default(null),
        recommendation: z.enum(['hire', 'maybe', 'no', '']).default(''),
        notes: z.string().trim().max(10_000).default(''),
      })
      .parse(req.body);
    const [row] = await db.insert(interviewFeedback).values({ orgId: actor.orgId, bookingId: b.id, userId: actor.userId, ...body }).returning();
    await audit(db, actor, 'interview.feedback', { type: 'booking', id: b.id }, null, { rating: body.rating, recommendation: body.recommendation });
    return reply.code(201).send(row);
  });
}
