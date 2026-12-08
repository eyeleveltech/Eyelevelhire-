// The dashboard, the audit log, sent emails, background tasks that failed, CV files, "send again" and the slot view.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, count, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CLOSED_STAGES, STAGES } from '@eyelevel/core';
import {
  applicationStageHistory,
  applications,
  auditLog,
  bookings,
  candidates,
  documents,
  inboxConnections,
  messages,
  tasks,
  users,
} from '@eyelevel/db';
import { READABLE_CV, cvText, docxPreviewHtml, getSettings, previewKind, mintLink, monthSpendUsd, resendEmail, resendMessage, slotOverview } from '@eyelevel/services';
import { actorOf, auth, requirePermission } from '../app.ts';
import { audit } from '../services/audit.ts';
import { badRequest, notFound } from '../errors.ts';
import { applicationScope, assertVisible } from '../services/visibility.ts';

const DAY = 86_400_000;
const MIME: Record<string, string> = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword', txt: 'text/plain' };

const SAFE_TYPES = new Set([...Object.values(MIME), 'image/png', 'image/jpeg']);

export async function opsRoutes(app: FastifyInstance) {
  const deps = app.deps;
  const db = app.db;

  app.get('/dashboard', { preHandler: requirePermission('applications.read') }, async (req) => {
    const a = auth(req);
    const orgId = a.orgId;
    const now = deps.now();
    const s = await getSettings(db, orgId);
    // a team leader's dashboard counts only the candidates they can see
    const scope = a.role === 'recruiter' ? applicationScope(db, a) : undefined;
    const byStage = await db.select({ stage: applications.stage, n: count() }).from(applications).where(and(eq(applications.orgId, orgId), scope)).groupBy(applications.stage);
    const stageCounts = Object.fromEntries(STAGES.map((st) => [st, 0])) as Record<string, number>;
    for (const r of byStage) stageCounts[r.stage] = Number(r.n);
    const [week] = await db.select({ n: count() }).from(applications).where(and(eq(applications.orgId, orgId), scope, gte(applications.receivedAt, new Date(now.getTime() - 7 * DAY))));
    // how far the applications of the last 30 days got (each reached stage counted once)
    const reached = await db
      .select({ stage: applicationStageHistory.toStage, n: sql<number>`count(distinct ${applicationStageHistory.applicationId})::int` })
      .from(applicationStageHistory)
      .innerJoin(applications, eq(applications.id, applicationStageHistory.applicationId))
      .where(and(eq(applications.orgId, orgId), scope, gte(applications.receivedAt, new Date(now.getTime() - 30 * DAY))))
      .groupBy(applicationStageHistory.toStage);
    const [received30] = await db.select({ n: count() }).from(applications).where(and(eq(applications.orgId, orgId), scope, gte(applications.receivedAt, new Date(now.getTime() - 30 * DAY))));
    const r = Object.fromEntries(reached.map((x) => [x.stage, Number(x.n)]));
    const funnel = [
      { key: 'received', label: 'Applied', n: Number(received30?.n ?? 0) },
      { key: 'shortlisted', label: 'Shortlisted', n: r.shortlisted ?? 0 },
      { key: 'screening_done', label: 'Talked to Tara', n: r.screening_done ?? 0 },
      { key: 'interview_booked', label: 'Booked an interview', n: r.interview_booked ?? 0 },
      { key: 'interviewed', label: 'Interviewed', n: r.interviewed ?? 0 },
      { key: 'hired', label: 'Hired', n: r.hired ?? 0 },
    ];
    const upcoming = await db
      .select({ id: bookings.id, applicationId: bookings.applicationId, startsAt: bookings.startsAt, endsAt: bookings.endsAt, name: bookings.contactName, role: applications.roleApplied, interviewer: users.name })
      .from(bookings)
      .innerJoin(applications, eq(applications.id, bookings.applicationId))
      .leftJoin(users, eq(users.id, bookings.interviewerUserId))
      .where(and(eq(bookings.orgId, orgId), eq(bookings.status, 'booked'), gte(bookings.startsAt, new Date(now.getTime() - 2 * 3600_000)), lt(bookings.startsAt, new Date(now.getTime() + 7 * DAY)), a.role === 'interviewer' ? eq(bookings.interviewerUserId, a.userId) : scope))
      .orderBy(asc(bookings.startsAt))
      .limit(50);
    const [failedTasks] = await db.select({ n: count() }).from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.status, 'failed')));
    const [failedEmails] = await db.select({ n: count() }).from(messages).where(and(eq(messages.orgId, orgId), eq(messages.status, 'failed')));
    const [conn] = await db.select({ email: inboxConnections.email, status: inboxConnections.status, lastPolledAt: inboxConnections.lastPolledAt }).from(inboxConnections).where(eq(inboxConnections.orgId, orgId));
    const p = await deps.providers(orgId);
    const open = Object.entries(stageCounts).filter(([st]) => !CLOSED_STAGES.has(st as never)).reduce((t, [, n]) => t + n, 0);
    return {
      stageCounts,
      open,
      newThisWeek: Number(week?.n ?? 0),
      needsReview: stageCounts.ai_scored ?? 0,
      funnel,
      upcoming,
      health: {
        emailsEnabled: s.automation.emailsEnabled,
        google: conn ? { email: conn.email, status: conn.status, lastPolledAt: conn.lastPolledAt } : null,
        ai: !!p.ai,
        voice: !!p.voice,
        failedTasks: Number(failedTasks?.n ?? 0),
        failedEmails: Number(failedEmails?.n ?? 0),
        aiSpentUsd: await monthSpendUsd(db, orgId, now),
        aiBudgetUsd: s.ai.monthlyBudgetUsd,
      },
    };
  });

  app.get('/audit', { preHandler: requirePermission('audit.read') }, async (req) => {
    const q = z
      .object({
        entityType: z.string().max(40).optional(),
        entityId: z.string().max(80).optional(),
        action: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(100),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    const rows = await db
      .select({ id: auditLog.id, at: auditLog.at, action: auditLog.action, entityType: auditLog.entityType, entityId: auditLog.entityId, before: auditLog.before, after: auditLog.after, ip: auditLog.ip, actor: users.name })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorUserId))
      .where(
        and(
          eq(auditLog.orgId, auth(req).orgId),
          q.entityType ? eq(auditLog.entityType, q.entityType) : undefined,
          q.entityId ? eq(auditLog.entityId, q.entityId) : undefined,
          q.action ? sql`${auditLog.action} like ${`${q.action}%`}` : undefined,
        ),
      )
      .orderBy(desc(auditLog.at))
      .limit(q.limit + 1)
      .offset(q.offset);
    return { items: rows.slice(0, q.limit), nextOffset: rows.length > q.limit ? q.offset + q.limit : null };
  });

  app.get('/messages', { preHandler: requirePermission('settings.read') }, async (req) => {
    const q = z
      .object({ status: z.enum(['queued', 'sent', 'failed', 'skipped']).optional(), template: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(100), offset: z.coerce.number().int().min(0).default(0) })
      .parse(req.query);
    const rows = await db
      .select({ id: messages.id, channel: messages.channel, applicationId: messages.applicationId, templateKey: messages.templateKey, toAddress: messages.toAddress, cc: messages.cc, subject: messages.subject, status: messages.status, error: messages.error, sentAt: messages.sentAt, createdAt: messages.createdAt, candidate: candidates.name })
      .from(messages)
      .leftJoin(applications, eq(applications.id, messages.applicationId))
      .leftJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(and(eq(messages.orgId, auth(req).orgId), q.status ? eq(messages.status, q.status) : undefined, q.template ? eq(messages.templateKey, q.template) : undefined))
      .orderBy(desc(messages.createdAt))
      .limit(q.limit + 1)
      .offset(q.offset);
    return { items: rows.slice(0, q.limit), nextOffset: rows.length > q.limit ? q.offset + q.limit : null };
  });

  app.get('/tasks', { preHandler: requirePermission('settings.read') }, async (req) => {
    const q = z.object({ status: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']).default('failed'), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(req.query);
    return db
      .select({ id: tasks.id, name: tasks.name, payload: tasks.payload, status: tasks.status, attempts: tasks.attempts, lastError: tasks.lastError, runAt: tasks.runAt, finishedAt: tasks.finishedAt, createdAt: tasks.createdAt })
      .from(tasks)
      .where(and(eq(tasks.orgId, auth(req).orgId), eq(tasks.status, q.status)))
      .orderBy(q.status === 'queued' ? asc(tasks.runAt) : desc(tasks.createdAt))
      .limit(q.limit);
  });

  // Try a failed task again (after fixing what was wrong, e.g. reconnecting Google)
  app.post<{ Params: { id: string } }>('/tasks/:id/retry', { preHandler: requirePermission('integrations.write') }, async (req) => {
    const actor = actorOf(req);
    const id = z.string().uuid().parse(req.params.id);
    const [row] = await db
      .update(tasks)
      .set({ status: 'queued', attempts: 0, runAt: deps.now(), lastError: null, finishedAt: null })
      .where(and(eq(tasks.id, id), eq(tasks.orgId, actor.orgId), inArray(tasks.status, ['failed', 'cancelled'])))
      .returning({ id: tasks.id, name: tasks.name });
    if (!row) throw notFound('No failed task with that id');
    await audit(db, actor, 'task.retried', { type: 'task', id }, null, { name: row.name });
    return { ok: true };
  });

  app.get('/slots', { preHandler: requirePermission('applications.read') }, async (req) => {
    const orgId = auth(req).orgId;
    return slotOverview(deps, orgId, await getSettings(db, orgId));
  });

  // ---- CV files ----
  const ownApplication = (req: Parameters<typeof auth>[0], id: string) => assertVisible(db, auth(req), id);

  /** A CV this person may see (404 for anything else, so ids cannot be probed), with its bytes. */
  const visibleDocument = async (req: Parameters<typeof auth>[0], rawId: string) => {
    const a = auth(req);
    const [d] = await db.select().from(documents).where(and(eq(documents.id, z.string().uuid().parse(rawId)), eq(documents.orgId, a.orgId)));
    if (!d) throw notFound('File not found');
    await assertVisible(db, a, d.applicationId).catch(() => {
      throw notFound('File not found');
    });
    return { d, data: await deps.storage.get(d.storageKey) };
  };

  app.get<{ Params: { id: string } }>('/documents/:id/download', { preHandler: requirePermission('applications.read') }, async (req, reply) => {
    const { d, data } = await visibleDocument(req, req.params.id);
    const safe = d.filename.replace(/[^\w.\- ]+/g, '_');
    return reply
      // the type an email sender claimed is not trusted: anything outside the known document types is a plain download
      .header('Content-Type', SAFE_TYPES.has(d.mimeType) ? d.mimeType : 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="${safe}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .send(data);
  });

  // The CV shown inside the admin instead of downloaded. The type comes from the file's name, never from what an
  // email sender claimed. Anything that is not a PDF is served under a sandbox with nothing allowed to run; a PDF is
  // left to the browser's own viewer (which refuses to work under a sandbox) and can never be read as a web page.
  app.get<{ Params: { id: string } }>('/documents/:id/preview', { preHandler: requirePermission('applications.read') }, async (req, reply) => {
    const { d, data } = await visibleDocument(req, req.params.id);
    const kind = previewKind(d.filename);
    if (!kind) throw badRequest('This file cannot be previewed. Download it instead.');
    const safe = d.filename.replace(/[^\w.\- ]+/g, '_');
    reply
      .header('Content-Disposition', `inline; filename="${safe}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store');
    if (kind !== 'pdf') reply.header('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox");
    if (kind === 'pdf') return reply.header('Content-Type', 'application/pdf').send(data);
    if (kind === 'text') return reply.header('Content-Type', 'text/plain; charset=utf-8').send(data);
    if (kind === 'image') return reply.header('Content-Type', /\.png$/i.test(d.filename) ? 'image/png' : 'image/jpeg').send(data);
    return reply.header('Content-Type', 'text/html; charset=utf-8').send(await docxPreviewHtml(d.filename, data));
  });

  app.post<{ Params: { id: string } }>('/applications/:id/documents', { preHandler: requirePermission('applications.write') }, async (req, reply) => {
    const actor = actorOf(req);
    const appId = z.string().uuid().parse(req.params.id);
    await ownApplication(req, appId);
    const file = await req.file();
    if (!file) throw badRequest('Choose a file.');
    const filename = file.filename.replace(/[^\w.\- ]+/g, '_').slice(-120) || 'file';
    const ext = filename.split('.').pop()?.toLowerCase() ?? '';
    if (!MIME[ext]) throw badRequest('Upload a PDF, Word (.docx) or text file.');
    const data = await file.toBuffer();
    if (file.file.truncated) throw badRequest('The file is larger than 10 MB.');
    const sha = createHash('sha256').update(data).digest('hex');
    const storageKey = `${actor.orgId}/cv/${sha.slice(0, 32)}-${filename.replace(/\s+/g, '_')}`;
    await deps.storage.put(storageKey, data);
    const extractedText = READABLE_CV.test(filename) ? await cvText(filename, data) : null;
    const [row] = await db
      .insert(documents)
      .values({ orgId: actor.orgId, applicationId: appId, kind: 'cv', filename, mimeType: MIME[ext]!, sizeBytes: data.length, storageKey, sha256: sha, extractedText })
      .returning({ id: documents.id, filename: documents.filename, sizeBytes: documents.sizeBytes, createdAt: documents.createdAt });
    await audit(db, actor, 'document.uploaded', { type: 'application', id: appId }, null, { documentId: row!.id, filename });
    return reply.code(201).send(row);
  });

  // A fresh private link to the candidate's page, to share another way (WhatsApp, phone) or to try the page.
  app.post<{ Params: { id: string } }>('/applications/:id/link', { preHandler: requirePermission('applications.write') }, async (req) => {
    const actor = actorOf(req);
    const id = z.string().uuid().parse(req.params.id);
    await ownApplication(req, id);
    const url = await mintLink(db, deps.config.appUrl, actor.orgId, id, deps.now());
    await audit(db, actor, 'candidate_link.created', { type: 'application', id }, null, null);
    return { url };
  });

  // ---- "send again" ----
  app.post<{ Params: { id: string } }>('/applications/:id/resend', { preHandler: requirePermission('applications.write'), config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const body = z.object({ kind: z.enum(['screening_link', 'invitation', 'confirmation']) }).parse(req.body);
    const id = z.string().uuid().parse(req.params.id);
    await ownApplication(req, id);
    const r = await resendEmail(deps, actorOf(req), id, body.kind);
    const m = resendMessage(r);
    return { outcome: m.ok ? 'sent' : 'skipped', email: r.email, whatsapp: r.whatsapp, message: m.message };
  });

}
