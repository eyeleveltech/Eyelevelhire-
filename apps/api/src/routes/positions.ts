// Jobs the company hires for. Replaces lib/roles.txt and the role questions in lib/talk.js.
import type { FastifyInstance } from 'fastify';
import { and, asc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { jobSlug } from '@eyelevel/core';
import { memberships, positions, type DbOrTx } from '@eyelevel/db';
import { AiAccountError, draftJobFromText, getSettings } from '@eyelevel/services';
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
  // the website's careers page
  onWebsite: z.boolean(),
  department: z.string().trim().max(120),
  employmentType: z.string().trim().max(120),
  location: z.string().trim().max(120),
  experience: z.string().trim().max(60),
  summary: z.string().trim().max(400),
  responsibilities: z.array(z.string().trim().min(1).max(300)).max(15),
  requirements: z.array(z.string().trim().min(1).max(300)).max(15),
  qualities: z.array(z.string().trim().min(1).max(300)).max(15),
  whatYouGet: z.array(z.string().trim().min(1).max(300)).max(15),
  benefits: z.array(z.string().trim().min(1).max(300)).max(15),
};

const list = (s: z.ZodArray<z.ZodString>) => s.default([]);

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
  onWebsite: fields.onWebsite.default(false),
  department: fields.department.default(''),
  employmentType: fields.employmentType.default(''),
  location: fields.location.default(''),
  experience: fields.experience.default(''),
  summary: fields.summary.default(''),
  responsibilities: list(fields.responsibilities),
  requirements: list(fields.requirements),
  qualities: list(fields.qualities),
  whatYouGet: list(fields.whatYouGet),
  benefits: list(fields.benefits),
});

/**
 * The first time a job is shown on the website it gets its address (/careers/<slug>, the website's own rule, made
 * unique) and its "date posted". Both are kept afterwards, so a link shared on WhatsApp or LinkedIn keeps working.
 */
async function websiteFields(db: DbOrTx, orgId: string, id: string | null, title: string, before: { slug: string | null; publishedAt: Date | null } | null, onWebsite: boolean) {
  if (!onWebsite || before?.slug) return {};
  const base = jobSlug(title) || 'job';
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const [taken] = await db
      .select({ id: positions.id })
      .from(positions)
      .where(and(eq(positions.orgId, orgId), eq(positions.slug, slug), id ? ne(positions.id, id) : undefined));
    if (!taken) return { slug, publishedAt: before?.publishedAt ?? new Date() };
  }
  throw badRequest('Could not make a web address for this job. Change its title a little.');
}

const draftBody = z.object({ text: z.string().trim().min(40, 'Paste the job description (a few lines at least).').max(20_000) });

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
    const web = await websiteFields(app.db, actor.orgId, null, body.title, null, body.onWebsite);
    const [row] = await app.db.insert(positions).values({ ...body, ...web, orgId: actor.orgId }).returning();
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
    const web = await websiteFields(app.db, actor.orgId, id, patch.title ?? before.title, before, patch.onWebsite ?? before.onWebsite);
    const [row] = await app.db.update(positions).set({ ...patch, ...web, updatedAt: new Date() }).where(eq(positions.id, id)).returning();
    await audit(app.db, actor, 'position.updated', { type: 'position', id }, before, row);
    return row;
  });

  // The AI reads a pasted job description and fills in the job; nothing is saved until HR saves the form.
  app.post('/positions/ai-draft', { preHandler: requirePermission('positions.write'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const actor = actorOf(req);
    const { text } = draftBody.parse(req.body);
    const p = await app.deps.providers(actor.orgId);
    if (!p.ai) throw badRequest('Connect Anthropic first (Settings > Integrations).');
    const s = await getSettings(app.db, actor.orgId);
    try {
      const r = await draftJobFromText(p.ai, s.ai.model, s.company.companyName, text);
      await audit(app.db, actor, 'position.ai_draft', { type: 'position', id: 'draft' }, null, { model: r.model, title: r.draft.title });
      return r.draft;
    } catch (err) {
      if (err instanceof AiAccountError) throw badRequest(err.message);
      throw badRequest('The AI could not read this description. Try again, or fill in the fields by hand.');
    }
  });
}
