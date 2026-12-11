// POST /v1/hooks/apply: the company website's apply form posts here directly (replaces the n8n webhook ->
// notification email -> inbox reading route). Public, so: only the listed website origins (or a server with the
// shared secret), a per-address rate limit, one CV file of a checked type, and validated, length-limited fields.
// The answer is what the website's form already expects: { ok: true } or { ok: false, message }.
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { organizations } from '@eyelevel/db';
import { looksLikeCv, publicJobs, receiveWebsiteApplication, websiteFormPayload, type UploadedFile } from '@eyelevel/services';

export const FORM_PATH = '/v1/hooks/apply';
/** The careers page of the website reads the open jobs from here (Jobs page: "Show on the website"). */
export const JOBS_PATH = '/v1/public/jobs';

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export async function formRoutes(app: FastifyInstance) {
  const origins = new Set(app.env.FORM_ORIGINS.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean));
  const deps = app.deps;
  let orgId: string | null = null;
  const org = async () => {
    if (orgId) return orgId;
    const [row] = await app.db.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, app.env.FORM_ORG_SLUG));
    orgId = row?.id ?? null;
    return orgId;
  };

  /** The website may read our answer (CORS) only if it is one of the listed origins. */
  const allowCors = (req: FastifyRequest, reply: FastifyReply) => {
    const o = req.headers.origin;
    if (o && origins.has(o)) {
      reply.header('Access-Control-Allow-Origin', o);
      reply.header('Vary', 'Origin');
    }
  };
  const refuse = (reply: FastifyReply, code: number, message: string) => reply.code(code).send({ ok: false, message });

  // Public: the same job posts anyone can read on the careers page. Any site may read them (the website at build time
  // and in the browser); a minute of caching keeps a busy careers page from reaching the database on every view.
  app.get(JOBS_PATH, { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Cache-Control', 'public, max-age=60');
    const id = await org();
    if (!id) {
      req.log.error({ slug: app.env.FORM_ORG_SLUG }, 'public jobs: company not found');
      return { openPositions: [], jobListings: {} };
    }
    return publicJobs(app.db, id);
  });

  app.options(FORM_PATH, async (req, reply) => {
    allowCors(req, reply);
    reply.header('Access-Control-Allow-Methods', 'POST');
    reply.header('Access-Control-Max-Age', '86400');
    return reply.code(204).send();
  });

  /** A server (n8n) forwarding the form proves itself with the shared secret. */
  const fromTrustedServer = (req: FastifyRequest) => {
    const secret = req.headers['x-form-secret'];
    return !!app.env.FORM_SECRET && typeof secret === 'string' && sameSecret(secret, app.env.FORM_SECRET);
  };

  // Browsers: 5 per 10 minutes per address. The trusted server is not limited: every applicant reaches us from its
  // one address, so a per-address limit there would turn real applicants away.
  app.post(FORM_PATH, { config: { rateLimit: { max: 5, timeWindow: '10 minutes', allowList: (req: FastifyRequest) => fromTrustedServer(req) } } }, async (req, reply) => {
    allowCors(req, reply);
    const origin = req.headers.origin;
    if (origin) {
      if (!origins.has(origin)) return refuse(reply, 403, 'Applications are only accepted from the company website.');
    } else if (!fromTrustedServer(req)) {
      return refuse(reply, 403, 'Applications are only accepted from the company website.');
    }
    if (!req.isMultipart()) return refuse(reply, 400, 'Please send the form with your CV attached.');

    let raw: string | null = null;
    let resume: UploadedFile | null = null;
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'resume' || resume) {
          await part.toBuffer(); // drain and ignore anything else
          continue;
        }
        resume = { filename: part.filename || 'cv', mimeType: part.mimetype || 'application/octet-stream', data: await part.toBuffer() };
      } else if (part.fieldname === 'payload' && typeof part.value === 'string') {
        raw = part.value;
      }
    }
    if (!raw) return refuse(reply, 400, 'The application details are missing.');
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return refuse(reply, 400, 'The application details could not be read.');
    }
    const parsed = websiteFormPayload.safeParse(json);
    if (!parsed.success) return refuse(reply, 400, parsed.error.issues[0]?.message ?? 'Some fields are not valid.');
    if (!resume) return refuse(reply, 400, 'Please upload your resume.');
    if (!looksLikeCv(resume)) return refuse(reply, 400, 'Please upload your resume as a PDF, Word, ODT or RTF file.');

    const id = await org();
    if (!id) {
      req.log.error({ slug: app.env.FORM_ORG_SLUG }, 'website form: company not found');
      return refuse(reply, 503, 'Applications cannot be received right now. Please email your CV instead.');
    }
    const r = await receiveWebsiteApplication(deps, id, parsed.data, resume);
    return reply.code(r.duplicate ? 200 : 201).send({ ok: true });
  });
}
