// Settings > Emails: every email the system sends, editable (subject, preview text, heading, body) with a live
// preview and "send me a test". Replaces editing lib/email.js.
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { TEMPLATES, TEMPLATE_KEYS, checkTemplate, isTemplateKey, newToken, sampleEmail, type TemplateKey } from '@eyelevel/core';
import { emailTemplates, users } from '@eyelevel/db';
import { renderFor, sendEmail, templateContent } from '@eyelevel/services';
import { actorOf, auth, requirePermission } from '../app.ts';
import { audit } from '../services/audit.ts';
import { badRequest } from '../errors.ts';

const contentBody = z.object({
  subject: z.string().trim().min(1).max(300),
  preheader: z.string().max(300).default(''),
  eyebrow: z.string().max(120).default(''),
  headline: z.string().max(300).default(''),
  body: z.string().max(20_000),
});

function keyOf(params: unknown): TemplateKey {
  const k = String((params as { key?: string }).key ?? '');
  if (!isTemplateKey(k)) throw badRequest(`Unknown email "${k}".`);
  return k;
}

export async function templateRoutes(app: FastifyInstance) {
  const deps = app.deps;
  const db = app.db;

  app.get('/templates', { preHandler: requirePermission('settings.read') }, async (req) => {
    const orgId = auth(req).orgId;
    const rows = await db.select({ key: emailTemplates.key, version: emailTemplates.version, updatedAt: emailTemplates.updatedAt }).from(emailTemplates).where(eq(emailTemplates.orgId, orgId));
    const saved = new Map(rows.map((r) => [r.key, r]));
    return TEMPLATE_KEYS.map((key) => {
      const d = TEMPLATES[key];
      return { key, name: d.name, audience: d.audience, when: d.when, customized: saved.has(key), version: saved.get(key)?.version ?? 0, updatedAt: saved.get(key)?.updatedAt ?? null };
    });
  });

  app.get<{ Params: { key: string } }>('/templates/:key', { preHandler: requirePermission('settings.read') }, async (req) => {
    const key = keyOf(req.params);
    const d = TEMPLATES[key];
    const t = await templateContent(db, auth(req).orgId, key);
    return { key, name: d.name, audience: d.audience, when: d.when, reason: d.reason, variables: d.variables, blocks: d.blocks, defaults: d.defaults, content: t.content, customized: t.customized, version: t.version };
  });

  app.put<{ Params: { key: string } }>('/templates/:key', { preHandler: requirePermission('settings.write') }, async (req) => {
    const actor = actorOf(req);
    const key = keyOf(req.params);
    const c = contentBody.parse(req.body);
    const before = await templateContent(db, actor.orgId, key);
    const body = JSON.stringify({ preheader: c.preheader, eyebrow: c.eyebrow, headline: c.headline, body: c.body });
    const [row] = await db
      .insert(emailTemplates)
      .values({ orgId: actor.orgId, key, subject: c.subject, body, version: 1, updatedBy: actor.userId })
      .onConflictDoUpdate({
        target: [emailTemplates.orgId, emailTemplates.key],
        set: { subject: c.subject, body, version: before.version + 1, updatedBy: actor.userId, updatedAt: new Date() },
      })
      .returning();
    await audit(db, actor, 'template.saved', { type: 'email_template', id: key }, before.content, c);
    return { ok: true, version: row!.version, warnings: checkTemplate(key, c) };
  });

  // Back to the built-in text
  app.delete<{ Params: { key: string } }>('/templates/:key', { preHandler: requirePermission('settings.write') }, async (req) => {
    const actor = actorOf(req);
    const key = keyOf(req.params);
    const before = await templateContent(db, actor.orgId, key);
    await db.delete(emailTemplates).where(and(eq(emailTemplates.orgId, actor.orgId), eq(emailTemplates.key, key)));
    await audit(db, actor, 'template.reset', { type: 'email_template', id: key }, before.content, null);
    return { ok: true };
  });

  // Live preview of unsaved text, with sample data
  app.post<{ Params: { key: string } }>('/templates/:key/preview', { preHandler: requirePermission('settings.read') }, async (req) => {
    const key = keyOf(req.params);
    const c = contentBody.parse(req.body);
    const s = sampleEmail(key, deps.config.appUrl);
    const r = await renderFor(deps, auth(req).orgId, key, s.vars, s.data, c);
    return { ...r, warnings: checkTemplate(key, c) };
  });

  // Sends the (unsaved) text with sample data to the person editing. Goes out even before emails are switched on.
  app.post<{ Params: { key: string } }>(
    '/templates/:key/test',
    { preHandler: requirePermission('settings.write'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const actor = actorOf(req);
      const key = keyOf(req.params);
      const c = contentBody.parse(req.body);
      const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, actor.userId!));
      const s = sampleEmail(key, deps.config.appUrl);
      try {
        await sendEmail(deps, { orgId: actor.orgId, key, idempotencyKey: `test:${key}:${newToken(8)}`, to: me!.email, vars: s.vars, data: s.data, content: c, ignoreSwitch: true });
      } catch (err) {
        return { ok: false, message: (err as Error).message.slice(0, 300) };
      }
      return { ok: true, message: `Sent to ${me!.email}.` };
    },
  );
}
