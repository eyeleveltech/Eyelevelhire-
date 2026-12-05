import type { FastifyInstance } from 'fastify';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { SETTINGS_SECTIONS, type SettingsSection } from '@eyelevel/core';
import { memberships, routingRules } from '@eyelevel/db';
import { actorOf, auth, requirePermission } from '../app.ts';
import { badRequest } from '../errors.ts';
import { audit } from '../services/audit.ts';
import { getSettings, putSection } from '../services/settings.ts';

const rulesBody = z.object({
  rules: z
    .array(
      z.object({
        keyword: z.string().trim().max(80),
        userId: z.string().uuid(),
        isFallback: z.boolean().default(false),
      }),
    )
    .max(100),
});

export async function settingsRoutes(app: FastifyInstance) {
  app.get('/settings', { preHandler: requirePermission('settings.read') }, async (req) => getSettings(app.db, auth(req).orgId));

  app.put<{ Params: { section: string } }>('/settings/:section', { preHandler: requirePermission('settings.write') }, async (req) => {
    const section = req.params.section as SettingsSection;
    if (!SETTINGS_SECTIONS.includes(section)) throw badRequest(`Unknown settings section "${req.params.section}".`);
    return putSection(app.db, actorOf(req), section, req.body);
  });

  // "role applied contains <keyword>" -> recruiter (was columns E-F of the Recruiters tab)
  app.get('/routing-rules', { preHandler: requirePermission('settings.read') }, async (req) =>
    app.db.select().from(routingRules).where(eq(routingRules.orgId, auth(req).orgId)).orderBy(asc(routingRules.priority)),
  );

  app.put('/routing-rules', { preHandler: requirePermission('settings.write') }, async (req) => {
    const actor = actorOf(req);
    const body = rulesBody.parse(req.body);
    if (body.rules.filter((r) => r.isFallback).length > 1) throw badRequest('Only one fallback rule is allowed.');
    const team = new Set((await app.db.select({ userId: memberships.userId }).from(memberships).where(eq(memberships.orgId, actor.orgId))).map((m) => m.userId));
    const outsider = body.rules.find((r) => !team.has(r.userId));
    if (outsider) throw badRequest('Every rule must point to a member of the team.');
    return app.db.transaction(async (tx) => {
      const before = await tx.select().from(routingRules).where(eq(routingRules.orgId, actor.orgId));
      await tx.delete(routingRules).where(eq(routingRules.orgId, actor.orgId));
      const rows = body.rules.length
        ? await tx
            .insert(routingRules)
            .values(body.rules.map((r, i) => ({ orgId: actor.orgId, keyword: r.isFallback ? '' : r.keyword, userId: r.userId, isFallback: r.isFallback, priority: (i + 1) * 10 })))
            .returning()
        : [];
      await audit(tx, actor, 'routing_rules.replaced', { type: 'routing_rules', id: actor.orgId }, before, rows);
      return rows;
    });
  });
}
