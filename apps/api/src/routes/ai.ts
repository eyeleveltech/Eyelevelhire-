// Settings > AI: the instructions Claude scores applications with (versioned, one active), a "try it" box, the
// model and cutoffs (in settings), and what it has cost this month. Also "score again" on one application.
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { aiEvaluations, aiPromptVersions, documents, skippedMessages, users } from '@eyelevel/db';
import {
  DEFAULT_PROMPT,
  activatePrompt,
  activePrompt,
  evaluate,
  getSettings,
  loadApp,
  monthSpendUsd,
  monthStart,
  openRolesText,
  roleOf,
  savePrompt,
  scoreApplication,
  AiAccountError,
} from '@eyelevel/services';
import { localDate, localStamp } from '@eyelevel/core';
import { actorOf, auth, requirePermission } from '../app.ts';
import { badRequest, notFound } from '../errors.ts';
import { assertVisible } from '../services/visibility.ts';

const promptBody = z.object({ systemPrompt: z.string().trim().min(50).max(30_000) });
const testBody = z.object({
  systemPrompt: z.string().trim().min(50).max(30_000).optional(),
  applicationId: z.string().uuid().optional(),
  text: z.string().max(30_000).optional(),
});

export async function aiRoutes(app: FastifyInstance) {
  const deps = app.deps;
  const db = app.db;

  app.get('/ai/prompt', { preHandler: requirePermission('settings.read') }, async (req) => {
    const orgId = auth(req).orgId;
    const active = await activePrompt(db, orgId);
    const versions = await db
      .select({ id: aiPromptVersions.id, version: aiPromptVersions.version, active: aiPromptVersions.active, createdAt: aiPromptVersions.createdAt, createdBy: users.name, systemPrompt: aiPromptVersions.systemPrompt })
      .from(aiPromptVersions)
      .leftJoin(users, eq(users.id, aiPromptVersions.createdBy))
      .where(eq(aiPromptVersions.orgId, orgId))
      .orderBy(desc(aiPromptVersions.version))
      .limit(50);
    return { active, isDefault: active.id === null, defaultPrompt: DEFAULT_PROMPT, openRoles: await openRolesText(db, orgId), versions };
  });

  app.post('/ai/prompt', { preHandler: requirePermission('settings.write') }, async (req) => {
    const body = promptBody.parse(req.body);
    return { version: await savePrompt(db, actorOf(req), body.systemPrompt) };
  });

  app.post<{ Params: { id: string } }>('/ai/prompt/:id/activate', { preHandler: requirePermission('settings.write') }, async (req) => {
    if (!(await activatePrompt(db, actorOf(req), z.string().uuid().parse(req.params.id)))) throw notFound('Version not found');
    return { ok: true };
  });

  // Scores an application (or pasted text) with the given instructions, without saving anything.
  app.post('/ai/test', { preHandler: requirePermission('settings.write'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const orgId = auth(req).orgId;
    const body = testBody.parse(req.body);
    const p = await deps.providers(orgId);
    if (!p.ai) throw badRequest('Save an Anthropic key in Integrations first.');
    const s = await getSettings(db, orgId);
    let input = { from: '', subject: 'Application', date: localStamp(deps.now(), s.company.timezone), body: body.text ?? '', attachmentNames: [] as string[], cvText: '' };
    if (body.applicationId) {
      const c = await loadApp(db, orgId, body.applicationId);
      if (!c) throw notFound('Application not found');
      const docs = await db.select().from(documents).where(eq(documents.applicationId, c.app.id));
      input = {
        from: c.candidate.email ?? '',
        subject: `Application: ${roleOf(c)}`,
        date: localStamp(c.app.receivedAt, s.company.timezone),
        body: [`Name: ${c.candidate.name}`, `Role applied for: ${roleOf(c)}`, ...Object.entries(c.app.profile).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)].join('\n'),
        attachmentNames: docs.map((d) => d.filename),
        cvText: docs.map((d) => d.extractedText ?? '').join('\n\n'),
      };
    } else if (!body.text?.trim()) throw badRequest('Pick an application or paste an application to try.');
    try {
      const e = await evaluate(db, p.ai, orgId, { model: s.ai.model, companyName: s.company.companyName, proceedAt: s.ai.proceedAt, holdAt: s.ai.holdAt, promptOverride: body.systemPrompt }, input);
      return { ok: true, score: e.score, recommendation: e.recommendation, why: e.why, strengths: e.strengths, gaps: e.gaps, mustHavesMet: e.mustHavesMet, mustHaveNote: e.mustHaveNote, extracted: e.extracted, costUsd: e.costMicroUsd / 1e6 };
    } catch (err) {
      return { ok: false, message: (err as Error).message.slice(0, 400) };
    }
  });

  app.get('/ai/usage', { preHandler: requirePermission('settings.read') }, async (req) => {
    const orgId = auth(req).orgId;
    const now = deps.now();
    const s = await getSettings(db, orgId);
    const start = await monthStart(db, orgId, now);
    const [ev] = await db
      .select({ n: sql<number>`count(*)::int`, tokensIn: sql<string>`coalesce(sum(${aiEvaluations.inputTokens}),0)`, tokensOut: sql<string>`coalesce(sum(${aiEvaluations.outputTokens}),0)` })
      .from(aiEvaluations)
      .where(and(eq(aiEvaluations.orgId, orgId), gte(aiEvaluations.createdAt, start)));
    const [sk] = await db.select({ n: sql<number>`count(*)::int` }).from(skippedMessages).where(and(eq(skippedMessages.orgId, orgId), gte(skippedMessages.createdAt, start)));
    const daily = await db
      .select({ day: sql<string>`to_char(${aiEvaluations.createdAt} at time zone ${s.company.timezone}, 'YYYY-MM-DD')`, n: sql<number>`count(*)::int`, micro: sql<string>`coalesce(sum(${aiEvaluations.costMicroUsd}),0)` })
      .from(aiEvaluations)
      .where(and(eq(aiEvaluations.orgId, orgId), gte(aiEvaluations.createdAt, start)))
      .groupBy(sql`1`)
      .orderBy(sql`1`);
    return {
      month: localDate(now, s.company.timezone).slice(0, 7),
      spentUsd: await monthSpendUsd(db, orgId, now),
      budgetUsd: s.ai.monthlyBudgetUsd,
      model: s.ai.model,
      scored: Number(ev?.n ?? 0),
      notApplications: Number(sk?.n ?? 0),
      tokensIn: Number(ev?.tokensIn ?? 0),
      tokensOut: Number(ev?.tokensOut ?? 0),
      daily: daily.map((d) => ({ day: d.day, scored: Number(d.n), usd: Number(d.micro) / 1e6 })),
    };
  });

  // "Score again" (after a CV upload, a job change or new instructions)
  app.post<{ Params: { id: string } }>('/applications/:id/rescore', { preHandler: requirePermission('applications.write') }, async (req) => {
    const actor = actorOf(req);
    const id = z.string().uuid().parse(req.params.id);
    await assertVisible(db, auth(req), id);
    const c = await loadApp(db, actor.orgId, id);
    if (!c) throw notFound('Application not found');
    try {
      if (!(await scoreApplication(deps, c))) throw badRequest('The AI is not connected or this month\'s budget is used up.');
    } catch (err) {
      if (err instanceof AiAccountError) throw badRequest(err.message);
      throw err;
    }
    const [e] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, c.app.id)).orderBy(desc(aiEvaluations.createdAt)).limit(1);
    return e;
  });
}
