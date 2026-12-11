// The candidate's private page (/c/<token>) and what it calls: page state, the Tara conversation, booking.
// No login: the token in the link is the key. Only its hash is stored; it says which application, the stage says
// what the page allows. Also ElevenLabs' post-call webhook.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  bookSlot,
  candidateState,
  finishScreening,
  parseConversation,
  readIntegration,
  resolveToken,
  screeningWebhook,
  sessionOrgOf,
  startScreening,
  verifyElevenLabsSignature,
  type RawConversation,
} from '@eyelevel/services';

const tokenParam = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) });
const bookBody = z.object({
  key: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
  name: z.string().trim().min(2).max(120),
  email: z
    .string()
    .trim()
    .max(200)
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/),
  phone: z
    .string()
    .transform((p) => p.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''))
    .pipe(z.string().regex(/^[6-9]\d{9}$/)),
});

export async function candidateRoutes(app: FastifyInstance) {
  const deps = app.deps;
  const limit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  async function resolve(params: unknown) {
    const p = tokenParam.safeParse(params);
    if (!p.success) return null;
    return resolveToken(deps.db, p.data.token, deps.now());
  }

  app.get('/c/:token', limit, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const r = await resolve(req.params);
    if (!r) return { valid: false };
    return (await candidateState(deps, r.orgId, r.applicationId)) ?? { valid: false };
  });

  app.post('/c/:token/screening/start', limit, async (req, reply) => {
    const r = await resolve(req.params);
    if (!r) return reply.code(404).send({ ok: false, msg: 'This link is not valid.' });
    const body = z.object({ consent: z.boolean() }).parse(req.body);
    return startScreening(deps, r.orgId, r.applicationId, body.consent);
  });

  // The browser could not open the call (ElevenLabs closed it, network ...): its reason goes to the server log
  app.post('/c/:token/screening/error', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const r = await resolve(req.params);
    if (!r) return reply.code(404).send({ ok: false });
    const body = z.object({ message: z.string().max(300).default(''), ua: z.string().max(200).default('') }).parse(req.body);
    deps.log('tara call failed in the browser', { applicationId: r.applicationId, reason: body.message, browser: body.ua });
    return { ok: true };
  });

  app.post('/c/:token/screening/finish', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const r = await resolve(req.params);
    if (!r) return reply.code(404).send({ ok: false, msg: 'This link is not valid.' });
    const body = z.object({ conversationId: z.string().max(100).default(''), attempt: z.number().int().min(0).max(100).default(0) }).parse(req.body);
    try {
      return await finishScreening(deps, r.orgId, r.applicationId, body.conversationId, body.attempt);
    } catch (err) {
      req.log.warn({ err }, 'screening finish failed');
      return { ok: true, done: false }; // the page asks again; the webhook may also fill it in
    }
  });

  app.post('/c/:token/book', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const r = await resolve(req.params);
    if (!r) return reply.code(404).send({ ok: false, msg: 'This booking link is not valid. Reply to our email and we will help.' });
    const parsed = bookBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, msg: 'Check your name, email and 10-digit mobile number, then submit again.' });
    return bookSlot(deps, r.orgId, r.applicationId, parsed.data);
  });

  // ElevenLabs post-call webhook. The signature is checked with the secret saved in Settings > Integrations.
  await app.register(async (hook) => {
    hook.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 2 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    hook.post('/hooks/elevenlabs', async (req, reply) => {
      const raw = String(req.body ?? '');
      let payload: { type?: string; data?: RawConversation };
      try {
        payload = JSON.parse(raw);
      } catch {
        return reply.code(400).send({ ok: false });
      }
      if (payload.type !== 'post_call_transcription' || !payload.data) return { ok: true, ignored: true };
      const conv = parseConversation(payload.data);
      const orgId = await sessionOrgOf(deps, conv);
      if (!orgId) return { ok: true, ignored: true }; // not started from one of our links
      const cfg = await readIntegration(deps.db, deps.config.masterKey, orgId, 'elevenlabs');
      const sig = req.headers['elevenlabs-signature'];
      if (!cfg?.webhookSecret || !verifyElevenLabsSignature(Array.isArray(sig) ? sig[0] : sig, raw, cfg.webhookSecret, deps.now().getTime())) {
        return reply.code(401).send({ ok: false });
      }
      await screeningWebhook(deps, conv);
      return { ok: true };
    });
  });
}
