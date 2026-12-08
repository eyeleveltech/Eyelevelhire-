// Candidates and their applications: the list recruiters work from, a candidate's full profile, stage moves,
// notes and reassignment. Replaces scrolling the Applications tab.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, getTableColumns, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { can, canTransition, STAGES, TRANSITIONS, type Role } from '@eyelevel/core';
import {
  aiEvaluations,
  applicationStageHistory,
  applications,
  bookings,
  candidates,
  documents,
  memberships,
  messages,
  notes,
  positions,
  screeningSessions,
  users,
} from '@eyelevel/db';
import { actorOf, auth, requirePermission } from '../app.ts';
import { badRequest, forbidden, notFound } from '../errors.ts';
import { audit } from '../services/audit.ts';
import { applicationScope } from '../services/visibility.ts';
import { createApplication, moveStage } from '../services/applications.ts';
import { findDuplicates, mergeCandidates, possibleDuplicates, skipRejectionMessage } from '@eyelevel/services';

const listQuery = z.object({
  stage: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').map((x) => x.trim()) : []))
    .pipe(z.array(z.enum(STAGES))),
  positionId: z.string().uuid().optional(),
  owner: z.union([z.literal('me'), z.literal('none'), z.string().uuid()]).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const createBody = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200).optional().or(z.literal('')),
  phone: z.string().max(30).optional(),
  city: z.string().max(80).optional(),
  roleApplied: z.string().trim().max(120).default(''),
  positionId: z.string().uuid().nullable().optional(),
});

// notify: false = do not send the rejection message for this one (only means something for Rejected / Not selected)
const stageBody = z.object({ to: z.enum(STAGES), reason: z.string().max(500).default(''), notify: z.boolean().default(true) });
const bulkStageBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(200), to: z.enum(STAGES), reason: z.string().max(500).default(''), notify: z.boolean().default(true) });
const closesWithMessage = (to: string) => to === 'rejected' || to === 'not_selected';
const mergeBody = z.object({ fromId: z.string().uuid() });
const noteBody = z.object({ body: z.string().trim().min(1).max(5000) });
const patchBody = z
  .object({
    ownerUserId: z.string().uuid().nullable(),
    positionId: z.string().uuid().nullable(),
    bringLaptop: z.boolean(),
  })
  .partial();

const SALARY_KEYS = ['currentCtc', 'expectedCtc'] as const;
function hideSalary<T extends Record<string, unknown>>(obj: T, role: Role): T {
  if (can(role, 'applications.read_salary')) return obj;
  const copy = { ...obj };
  for (const k of SALARY_KEYS) delete copy[k];
  return copy;
}

const hideCtc = (c: unknown) => Object.fromEntries(Object.entries((c ?? {}) as Record<string, unknown>).filter(([k]) => !/ctc/i.test(k)));

export async function applicationRoutes(app: FastifyInstance) {
  const db = app.db;

  /** Interviewers see their interviews' candidates; team leaders see what the AI recommends for their jobs (visibility.ts). */
  function visibleTo(req: FastifyRequest): SQL | undefined {
    return applicationScope(db, auth(req));
  }

  const seesEveryone = (req: FastifyRequest) => visibleTo(req) === undefined;

  async function loadOwn(req: FastifyRequest, id: string) {
    const a = auth(req);
    const [row] = await db
      .select()
      .from(applications)
      .where(and(eq(applications.id, id), eq(applications.orgId, a.orgId), visibleTo(req)));
    if (!row) throw notFound('Application not found');
    return row;
  }

  app.get('/applications', { preHandler: requirePermission('applications.read') }, async (req) => {
    const a = auth(req);
    const q = listQuery.parse(req.query);
    const where = and(
      eq(applications.orgId, a.orgId),
      visibleTo(req),
      q.stage.length ? inArray(applications.stage, q.stage) : undefined,
      q.positionId ? eq(applications.positionId, q.positionId) : undefined,
      q.owner === 'me'
        ? eq(applications.ownerUserId, a.userId)
        : q.owner === 'none'
          ? sql`${applications.ownerUserId} is null`
          : q.owner
            ? eq(applications.ownerUserId, q.owner)
            : undefined,
      q.q
        ? or(
            ilike(candidates.name, `%${q.q}%`),
            ilike(candidates.email, `%${q.q}%`),
            ilike(candidates.phone, `%${q.q.replace(/\D/g, '') || q.q}%`),
            ilike(applications.roleApplied, `%${q.q}%`),
          )
        : undefined,
    );
    const rows = await db
      .select({
        id: applications.id,
        stage: applications.stage,
        stageChangedAt: applications.stageChangedAt,
        roleApplied: applications.roleApplied,
        positionId: applications.positionId,
        positionTitle: positions.title,
        source: applications.source,
        receivedAt: applications.receivedAt,
        ownerUserId: applications.ownerUserId,
        ownerName: users.name,
        candidate: { id: candidates.id, name: candidates.name, email: candidates.email, phone: candidates.phone, city: candidates.city },
      })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .leftJoin(positions, eq(positions.id, applications.positionId))
      .leftJoin(users, eq(users.id, applications.ownerUserId))
      .where(where)
      .orderBy(desc(applications.receivedAt), desc(applications.id))
      .limit(q.limit + 1)
      .offset(q.offset);
    const page = rows.slice(0, q.limit);
    // the latest AI score of each application on this page
    const ids = page.map((r) => r.id);
    const evals = ids.length
      ? await db
          .select({ applicationId: aiEvaluations.applicationId, score: aiEvaluations.score, recommendation: aiEvaluations.recommendation, createdAt: aiEvaluations.createdAt })
          .from(aiEvaluations)
          .where(inArray(aiEvaluations.applicationId, ids))
          .orderBy(desc(aiEvaluations.createdAt))
      : [];
    const latest = new Map<string, (typeof evals)[number]>();
    for (const e of evals) if (!latest.has(e.applicationId)) latest.set(e.applicationId, e);
    // only for people who see every candidate: a team leader cannot open the other record anyway
    const dupes = seesEveryone(req) ? await possibleDuplicates(db, a.orgId, page.map((r) => r.candidate.id)) : new Set<string>();
    return {
      items: page.map((r) => ({
        ...r,
        ai: latest.has(r.id) ? { score: latest.get(r.id)!.score, recommendation: latest.get(r.id)!.recommendation } : null,
        possibleDuplicate: dupes.has(r.candidate.id),
      })),
      nextOffset: rows.length > q.limit ? q.offset + q.limit : null,
    };
  });

  app.get<{ Params: { id: string } }>('/applications/:id', { preHandler: requirePermission('applications.read') }, async (req) => {
    const a = auth(req);
    const row = await loadOwn(req, z.string().uuid().parse(req.params.id));
    const [cand] = await db.select().from(candidates).where(eq(candidates.id, row.candidateId));
    const screenings = await db
      .select({ id: screeningSessions.id, status: screeningSessions.status, startedAt: screeningSessions.startedAt, completedAt: screeningSessions.completedAt, candidateTurns: screeningSessions.candidateTurns, summary: screeningSessions.summary, collected: screeningSessions.collected, conversationId: screeningSessions.conversationId, durationSecs: screeningSessions.durationSecs })
      .from(screeningSessions)
      .where(eq(screeningSessions.applicationId, row.id))
      .orderBy(desc(screeningSessions.startedAt));
    const [evals, history, noteRows, bookingRows, messageRows, docRows, others] = await Promise.all([
      db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, row.id)).orderBy(desc(aiEvaluations.createdAt)),
      db.select().from(applicationStageHistory).where(eq(applicationStageHistory.applicationId, row.id)).orderBy(asc(applicationStageHistory.at)),
      db
        .select({ id: notes.id, body: notes.body, createdAt: notes.createdAt, author: users.name })
        .from(notes)
        .leftJoin(users, eq(users.id, notes.authorUserId))
        .where(eq(notes.applicationId, row.id))
        .orderBy(desc(notes.createdAt)),
      db
        .select({ ...getTableColumns(bookings), interviewerName: users.name })
        .from(bookings)
        .leftJoin(users, eq(users.id, bookings.interviewerUserId))
        .where(eq(bookings.applicationId, row.id))
        .orderBy(desc(bookings.createdAt)),
      db
        .select({ id: messages.id, channel: messages.channel, templateKey: messages.templateKey, subject: messages.subject, toAddress: messages.toAddress, status: messages.status, error: messages.error, sentAt: messages.sentAt, createdAt: messages.createdAt })
        .from(messages)
        .where(eq(messages.applicationId, row.id))
        .orderBy(desc(messages.createdAt)),
      db
        .select({ id: documents.id, kind: documents.kind, filename: documents.filename, mimeType: documents.mimeType, sizeBytes: documents.sizeBytes, createdAt: documents.createdAt })
        .from(documents)
        .where(eq(documents.applicationId, row.id)),
      // the same person's other applications (repeat applicants)
      db
        .select({ id: applications.id, roleApplied: applications.roleApplied, positionId: applications.positionId, stage: applications.stage, receivedAt: applications.receivedAt })
        .from(applications)
        .where(and(eq(applications.candidateId, row.candidateId), sql`${applications.id} <> ${row.id}`))
        .orderBy(asc(applications.receivedAt)),
    ]);
    // names, so people without access to the team list (interviewers) still see who is who
    const [ownerRow] = row.ownerUserId ? await db.select({ name: users.name }).from(users).where(eq(users.id, row.ownerUserId)) : [];
    return {
      ...row,
      ownerName: ownerRow?.name ?? null,
      profile: hideSalary(row.profile as Record<string, unknown>, a.role),
      saidProfile: hideSalary(row.saidProfile as Record<string, unknown>, a.role),
      candidate: cand,
      evaluations: evals,
      history,
      notes: noteRows,
      bookings: bookingRows,
      messages: messageRows,
      documents: docRows,
      otherApplications: others,
      duplicates: seesEveryone(req) ? await findDuplicates(db, a.orgId, row.candidateId) : [],
      screenings: can(a.role, 'applications.read_salary') ? screenings : screenings.map((x) => ({ ...x, collected: hideCtc(x.collected), summary: x.summary.split('\n').filter((l) => !/ctc/i.test(l)).join('\n') })),
      nextStages: TRANSITIONS[row.stage],
    };
  });

  app.post('/applications', { preHandler: requirePermission('applications.write') }, async (req, reply) => {
    const body = createBody.parse(req.body);
    if (!body.email && !body.phone) throw badRequest('Give an email address or a phone number.');
    const id = await createApplication(db, actorOf(req), { ...body, email: body.email || null, phone: body.phone || null, source: 'manual' });
    return reply.code(201).send({ id });
  });

  app.post<{ Params: { id: string } }>('/applications/:id/stage', { preHandler: requirePermission('applications.write') }, async (req) => {
    const id = z.string().uuid().parse(req.params.id);
    const row = await loadOwn(req, id);
    const body = stageBody.parse(req.body);
    const actor = actorOf(req);
    // recorded first, so the automation can never send it before it sees the choice
    if (!body.notify && closesWithMessage(body.to) && canTransition(row.stage, body.to)) await skipRejectionMessage(db, actor.orgId, id);
    return moveStage(db, actor, id, body.to, body.reason);
  });

  // Several candidates at once (e.g. "Reject selected" on the list). Each moves on its own, by the same rules as
  // one at a time; the ones that cannot make this move (already closed, another stage) are reported, not changed.
  app.post('/applications/bulk/stage', { preHandler: requirePermission('applications.write') }, async (req) => {
    const body = bulkStageBody.parse(req.body);
    const actor = actorOf(req);
    const ids = [...new Set(body.ids)];
    const moved: string[] = [];
    const skipped: { id: string; reason: string }[] = [];
    for (const id of ids) {
      try {
        const row = await loadOwn(req, id);
        if (!body.notify && closesWithMessage(body.to) && canTransition(row.stage, body.to)) await skipRejectionMessage(db, actor.orgId, id);
        await moveStage(db, actor, id, body.to, body.reason);
        moved.push(id);
      } catch (err) {
        skipped.push({ id, reason: err instanceof Error ? err.message : 'Could not be moved' });
      }
    }
    return { moved: moved.length, skipped };
  });

  // Two records of the same person become one: the other record's applications move to this one. Only for people
  // who see every candidate, so nobody merges in a record they cannot open.
  app.post<{ Params: { id: string } }>('/candidates/:id/merge', { preHandler: requirePermission('applications.write') }, async (req) => {
    if (!seesEveryone(req)) throw forbidden('Only an owner or admin can merge candidates.');
    const keepId = z.string().uuid().parse(req.params.id);
    const { fromId } = mergeBody.parse(req.body);
    return mergeCandidates(db, actorOf(req), keepId, fromId);
  });

  app.post<{ Params: { id: string } }>('/applications/:id/notes', { preHandler: requirePermission('applications.write') }, async (req, reply) => {
    const actor = actorOf(req);
    const id = z.string().uuid().parse(req.params.id);
    await loadOwn(req, id);
    const body = noteBody.parse(req.body);
    const [row] = await db.insert(notes).values({ orgId: actor.orgId, applicationId: id, authorUserId: actor.userId, body: body.body }).returning();
    await audit(db, actor, 'note.added', { type: 'application', id }, null, { noteId: row!.id });
    return reply.code(201).send(row);
  });

  app.patch<{ Params: { id: string } }>('/applications/:id', { preHandler: requirePermission('applications.write') }, async (req) => {
    const actor = actorOf(req);
    const id = z.string().uuid().parse(req.params.id);
    const before = await loadOwn(req, id);
    const patch = patchBody.parse(req.body);
    if (!Object.keys(patch).length) throw badRequest('Nothing to change.');
    if (patch.ownerUserId) {
      const [m] = await db.select().from(memberships).where(and(eq(memberships.orgId, actor.orgId), eq(memberships.userId, patch.ownerUserId)));
      if (!m) throw badRequest('The recruiter must be a member of the team.');
    }
    if (patch.positionId) {
      const [p] = await db.select().from(positions).where(and(eq(positions.orgId, actor.orgId), eq(positions.id, patch.positionId)));
      if (!p) throw badRequest('Job not found.');
    }
    const [row] = await db.update(applications).set({ ...patch, updatedAt: new Date() }).where(eq(applications.id, id)).returning();
    await audit(
      db,
      actor,
      'application.updated',
      { type: 'application', id },
      { ownerUserId: before.ownerUserId, positionId: before.positionId, bringLaptop: before.bringLaptop },
      patch,
    );
    // a new recruiter on a booked interview is told by the worker (phase 1), as the Sheet's column E did
    return row;
  });
}
