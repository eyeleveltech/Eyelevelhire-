// Settings > Integrations: Google (Gmail + Calendar, connected with OAuth), Anthropic and ElevenLabs keys.
// Keys are stored encrypted with MASTER_KEY and never sent back: the panel only sees a hint ("sk-ant...abcd").
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { newToken, safeEqual } from '@eyelevel/core';
import { inboxConnections, skippedMessages } from '@eyelevel/db';
import {
  DEFAULT_GMAIL_QUERY,
  exchangeGoogleCode,
  getSettings,
  googleAuthUrl,
  keyHint,
  readIntegration,
  removeIntegration,
  runIntake,
  saveGoogleConnection,
  saveIntegration,
} from '@eyelevel/services';
import { actorOf, auth, requirePermission } from '../app.ts';
import { audit } from '../services/audit.ts';
import { badRequest, notFound } from '../errors.ts';

const STATE_COOKIE = 'el_google_state';
const kindParam = z.object({ kind: z.enum(['google', 'anthropic', 'elevenlabs']) });

export async function integrationRoutes(app: FastifyInstance) {
  const deps = app.deps;
  const db = app.db;
  const redirectUri = `${deps.config.appUrl}/v1/integrations/google/callback`;
  const secure = app.env.APP_URL.startsWith('https://');

  app.get('/integrations', { preHandler: requirePermission('settings.read') }, async (req) => {
    const orgId = auth(req).orgId;
    const [conn] = await db.select().from(inboxConnections).where(eq(inboxConnections.orgId, orgId));
    const ai = await readIntegration(db, deps.config.masterKey, orgId, 'anthropic');
    const voice = await readIntegration(db, deps.config.masterKey, orgId, 'elevenlabs');
    const settings = await getSettings(db, orgId);
    return {
      emailsEnabled: settings.automation.emailsEnabled,
      google: {
        configured: !!deps.config.google, // GOOGLE_CLIENT_ID / SECRET set on the server
        redirectUri,
        connected: conn?.status === 'active',
        email: conn?.email ?? null,
        status: conn?.status ?? null,
        searchQuery: conn?.searchQuery ?? DEFAULT_GMAIL_QUERY,
        defaultQuery: DEFAULT_GMAIL_QUERY,
        earliestDate: conn?.earliestDate ?? null,
        lastPolledAt: conn?.lastPolledAt ?? null,
      },
      anthropic: { connected: !!ai, keyHint: ai ? keyHint(ai.apiKey) : null },
      elevenlabs: {
        connected: !!voice,
        keyHint: voice ? keyHint(voice.apiKey) : null,
        agentId: voice?.agentId ?? null,
        webhookSecretSet: !!voice?.webhookSecret,
        webhookUrl: `${deps.config.appUrl}/v1/hooks/elevenlabs`,
      },
    };
  });

  app.put('/integrations/anthropic', { preHandler: requirePermission('integrations.write') }, async (req) => {
    const v = await saveIntegration(db, actorOf(req), deps.config.masterKey, 'anthropic', req.body);
    return { connected: true, keyHint: keyHint(v.apiKey) };
  });

  // The key and the webhook secret may be left empty to keep the saved ones (the panel never has them).
  app.put('/integrations/elevenlabs', { preHandler: requirePermission('integrations.write') }, async (req) => {
    const actor = actorOf(req);
    const body = z
      .object({ apiKey: z.string().trim().max(300).optional(), agentId: z.string().trim().max(120), webhookSecret: z.string().trim().max(300).optional() })
      .parse(req.body);
    const old = await readIntegration(db, deps.config.masterKey, actor.orgId, 'elevenlabs');
    const v = await saveIntegration(db, actor, deps.config.masterKey, 'elevenlabs', {
      apiKey: body.apiKey || old?.apiKey || '',
      agentId: body.agentId,
      webhookSecret: body.webhookSecret ?? old?.webhookSecret ?? '',
    });
    return { connected: true, keyHint: keyHint(v.apiKey), agentId: v.agentId, webhookSecretSet: !!v.webhookSecret };
  });

  app.delete<{ Params: { kind: string } }>('/integrations/:kind', { preHandler: requirePermission('integrations.write') }, async (req) => {
    const { kind } = kindParam.parse(req.params);
    await removeIntegration(db, actorOf(req), kind);
    return { ok: true };
  });

  // ---- Google: the admin is sent to Google, signs in with the hiring mailbox, and comes back here ----
  app.get('/integrations/google/connect', { preHandler: requirePermission('integrations.write') }, async (_req, reply) => {
    if (!deps.config.google) throw badRequest('Google sign-in is not set up on the server (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).');
    const state = newToken(18);
    reply.setCookie(STATE_COOKIE, state, { path: '/v1/integrations/google', httpOnly: true, sameSite: 'lax', secure, maxAge: 600 });
    return { url: googleAuthUrl(deps.config.google.clientId, redirectUri, state) };
  });

  app.get('/integrations/google/callback', { preHandler: requirePermission('integrations.write') }, async (req, reply) => {
    const back = (result: string) => reply.redirect(`/admin/settings/integrations?google=${encodeURIComponent(result)}`);
    const q = z.object({ code: z.string().max(2000).optional(), state: z.string().max(100).optional(), error: z.string().max(200).optional() }).parse(req.query);
    const expected = req.cookies[STATE_COOKIE];
    reply.clearCookie(STATE_COOKIE, { path: '/v1/integrations/google' });
    if (q.error) return back(q.error === 'access_denied' ? 'cancelled' : 'failed');
    if (!q.code || !q.state || !expected || !safeEqual(q.state, expected)) return back('failed');
    if (!deps.config.google) return back('failed');
    try {
      const conn = await exchangeGoogleCode(deps.config.google, q.code, redirectUri);
      await saveGoogleConnection(db, actorOf(req), deps.config.masterKey, conn);
      return back('connected');
    } catch (err) {
      req.log.warn({ err }, 'google connect failed');
      return back('failed');
    }
  });

  app.patch('/integrations/google', { preHandler: requirePermission('integrations.write') }, async (req) => {
    const actor = actorOf(req);
    const body = z
      .object({
        searchQuery: z.string().trim().min(3).max(2000),
        earliestDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the form 2026-08-01'),
      })
      .partial()
      .parse(req.body);
    const [conn] = await db.select().from(inboxConnections).where(eq(inboxConnections.orgId, actor.orgId));
    if (!conn) throw badRequest('Connect Google first.');
    await db.update(inboxConnections).set(body).where(eq(inboxConnections.id, conn.id));
    await audit(db, actor, 'integration.google_updated', { type: 'integration', id: 'google' }, { searchQuery: conn.searchQuery, earliestDate: conn.earliestDate }, body);
    return { ok: true };
  });

  // "Test" buttons: one cheap call each, the error shown as Google / Anthropic / ElevenLabs gave it
  app.post<{ Params: { kind: string } }>('/integrations/:kind/test', { preHandler: requirePermission('integrations.write') }, async (req) => {
    const { kind } = kindParam.parse(req.params);
    const orgId = auth(req).orgId;
    const p = await deps.providers(orgId);
    try {
      if (kind === 'google') {
        if (!p.inbox) return { ok: false, message: 'Google is not connected.' };
        await p.inbox.search('in:inbox', 1);
        return { ok: true, message: `Connected as ${p.googleEmail}. Gmail and Calendar are reachable.` };
      }
      if (kind === 'anthropic') {
        if (!p.ai) return { ok: false, message: 'No Anthropic key saved.' };
        const s = await getSettings(db, orgId);
        const r = await p.ai.complete({ model: s.ai.model, system: 'Reply with the word OK.', user: 'Test', maxTokens: 10 });
        return { ok: true, message: `The key works (model ${r.model}).` };
      }
      if (!p.voice) return { ok: false, message: 'No ElevenLabs key saved.' };
      await p.voice.signedUrl();
      return { ok: true, message: 'The key and the agent work.' };
    } catch (err) {
      return { ok: false, message: (err as Error).message.slice(0, 400) };
    }
  });

  // ---- reading the hiring inbox ----
  app.post('/intake/run', { preHandler: requirePermission('integrations.write'), config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req) => {
    const actor = actorOf(req);
    const r = await runIntake(deps, actor.orgId, { max: 25, budgetMs: 60_000 });
    await audit(db, actor, 'intake.run', { type: 'integration', id: 'google' }, null, { added: r.added, skipped: r.skipped });
    return r;
  });

  app.get('/intake/skipped', { preHandler: requirePermission('settings.read') }, async (req) =>
    db
      .select()
      .from(skippedMessages)
      .where(eq(skippedMessages.orgId, auth(req).orgId))
      .orderBy(desc(skippedMessages.createdAt))
      .limit(200),
  );

  // Forget the decision: the next inbox read looks at this email again (if it is still inside the search window).
  app.post<{ Params: { id: string } }>('/intake/skipped/:id/retry', { preHandler: requirePermission('integrations.write') }, async (req) => {
    const actor = actorOf(req);
    const id = z.string().uuid().parse(req.params.id);
    const [row] = await db
      .delete(skippedMessages)
      .where(and(eq(skippedMessages.id, id), eq(skippedMessages.orgId, actor.orgId)))
      .returning();
    if (!row) throw notFound('Not found');
    await audit(db, actor, 'intake.retry', { type: 'skipped_message', id }, { subject: row.subject }, null);
    return { ok: true };
  });
}
