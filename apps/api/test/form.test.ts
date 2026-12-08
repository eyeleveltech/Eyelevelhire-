// The website's apply form posting straight to POST /v1/hooks/apply: exact fields, CV stored, AI scored by the
// worker, CORS for the website only, duplicates ignored, bad files refused, and the n8n notification email for the
// same application skipped by the inbox reader.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { applications, candidates, documents, inboxConnections, notes, openDatabase, positions, skippedMessages, type Database } from '@eyelevel/db';
import { DEFAULT_GMAIL_QUERY, MemoryStorage, fakeProviders, fakeWorld, makeDeps, runIntake, type Deps, type FakeWorld } from '@eyelevel/services';
import { buildHandlers, startWorker, type RunningWorker } from '@eyelevel/worker';
import { buildApp } from '../src/app.ts';
import { loadEnv } from '../src/env.ts';
import { bootstrapOrg } from '../src/services/bootstrap.ts';
import { testAt, testYmd } from './clock.ts';

const SITE = 'https://theeyelevelstudio.com';
const now = testAt(0, '04:30');
let database: Database;
let app: FastifyInstance;
let deps: Deps;
let world: FakeWorld;
let worker: RunningWorker;
let orgId: string;

const PDF = Buffer.from('%PDF-1.4\nKiran Kumar, video editor, 4 years. Premiere Pro, After Effects.\n%%EOF');
const form = (over: Record<string, unknown> = {}) => ({
  firstName: 'Kiran',
  lastName: 'Kumar',
  email: 'kiran@example.com',
  phone: '+91 98765 43210',
  street: '12 Anna Salai',
  city: 'Chennai',
  state: 'Tamil Nadu',
  zipCode: '600002',
  country: 'India',
  currentSalary: '4.5 LPA',
  currentJobTitle: 'Video Editor',
  expectedSalary: '6 LPA',
  noticePeriod: '30 days',
  employeeName: '',
  employeeCode: '',
  employeeEmail: '',
  position: 'Video Editor',
  education: [{ degree: 'B.Sc Visual Communication', institution: 'Loyola College', year: '2021' }],
  isFresher: false,
  experience: [{ company: 'Frame Studio', title: 'Video Editor', duration: '3 years' }],
  socialLinks: [{ platform: 'linkedin', label: 'LinkedIn', url: 'https://linkedin.com/in/kiran' }],
  linkedIn: 'https://linkedin.com/in/kiran',
  ...over,
});

/** The same multipart body the website's fetch(FormData) sends. */
function multipart(payload: unknown, file: { name: string; data: Buffer; type?: string } | null = { name: 'Kiran CV.pdf', data: PDF }) {
  const b = '----eyelevelFormTest';
  const parts: Buffer[] = [];
  if (payload !== undefined) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="payload"\r\n\r\n${typeof payload === 'string' ? payload : JSON.stringify(payload)}\r\n`));
  if (file) {
    parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="resume"; filename="${file.name}"\r\nContent-Type: ${file.type ?? 'application/pdf'}\r\n\r\n`));
    parts.push(file.data, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${b}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${b}` };
}

const send = (payload: unknown, opts: { origin?: string | null; secret?: string; file?: { name: string; data: Buffer; type?: string } | null; ip?: string } = {}) => {
  const m = multipart(payload, opts.file === undefined ? { name: 'Kiran CV.pdf', data: PDF } : opts.file);
  const headers: Record<string, string> = { 'content-type': m.type };
  if (opts.origin !== null) headers.origin = opts.origin ?? SITE;
  if (opts.secret) headers['x-form-secret'] = opts.secret;
  return app.inject({ method: 'POST', url: '/v1/hooks/apply', headers, payload: m.body, remoteAddress: opts.ip ?? '10.0.0.1' });
};

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: 'http://localhost:4000', FORM_SECRET: 'n8n-shared-secret-123' } as NodeJS.ProcessEnv);
  world = fakeWorld();
  deps = makeDeps(database.db, env, { providers: fakeProviders(world), storage: new MemoryStorage(), now: () => now, log: () => {} });
  app = await buildApp({ db: database.db, env, logger: false, deps });
  worker = startWorker({ db: database.db, handlers: buildHandlers(deps), log: () => {} }, { autostart: false });
  const r = await bootstrapOrg(database.db, { orgName: 'EyeLevel Growth Studio', orgSlug: 'eyelevel', owner: { email: 'owner@example.com', name: 'Akmal Billekar', password: 'owner-password-1' } });
  orgId = r.orgId;
  await database.db.insert(positions).values({ orgId, title: 'Video Editor', status: 'open', matchKeywords: ['video'] });
  world.ai.respond = () => ({ name: 'Kiran Kumar', fit_score: 8, must_haves_met: true, why: 'Solid editing reel.', is_application: true });
});

afterAll(async () => {
  await worker?.stop();
  await app?.close();
  await database?.close();
});

describe('website apply form', () => {
  let appId = '';

  it('creates the application from the typed fields, stores the CV and the full form, and lets the site read the answer', async () => {
    const res = await send(form());
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true });
    expect(res.headers['access-control-allow-origin']).toBe(SITE);

    const [a] = await database.db.select().from(applications).where(eq(applications.orgId, orgId));
    appId = a!.id;
    expect(a).toMatchObject({ source: 'website_form', roleApplied: 'Video Editor', stage: 'received' });
    expect(a!.profile).toMatchObject({ currentCtc: '4.5 LPA', expectedCtc: '6 LPA', noticePeriod: '30 days', highestEducation: 'B.Sc Visual Communication', currentCompany: 'Frame Studio' });
    const [c] = await database.db.select().from(candidates).where(eq(candidates.id, a!.candidateId));
    expect(c).toMatchObject({ name: 'Kiran Kumar', email: 'kiran@example.com', city: 'Chennai' });
    const [d] = await database.db.select().from(documents).where(eq(documents.applicationId, appId));
    expect(d).toMatchObject({ filename: 'Kiran CV.pdf', sizeBytes: PDF.length });
    const [n] = await database.db.select().from(notes).where(eq(notes.applicationId, appId));
    expect(n!.body).toContain('Address: 12 Anna Salai, Chennai, Tamil Nadu, 600002, India');
    expect(n!.body).toContain('Experience: Video Editor at Frame Studio (3 years)');
  });

  it('is scored by AI in the background', async () => {
    await worker.drain(now);
    const [a] = await database.db.select().from(applications).where(eq(applications.id, appId));
    expect(a!.stage).toBe('ai_scored');
    expect(world.ai.calls.at(-1)!.user).toContain('currentCtc: 4.5 LPA');
    expect(world.ai.calls.at(-1)!.user).toContain('experience: Video Editor at Frame Studio (3 years)');
  });

  it('does not add the same submission twice (double click, retry)', async () => {
    const res = await send(form());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(await database.db.select().from(applications).where(eq(applications.orgId, orgId))).toHaveLength(1);
  });

  it('refuses other websites, and servers without the shared secret', async () => {
    const other = await send(form({ email: 'x1@example.com' }), { origin: 'https://evil.example', ip: '10.0.0.2' });
    expect(other.statusCode).toBe(403);
    expect(other.json().ok).toBe(false);
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    expect((await send(form({ email: 'x2@example.com' }), { origin: null, ip: '10.0.0.2' })).statusCode).toBe(403);
    expect((await send(form({ email: 'x3@example.com' }), { origin: null, secret: 'wrong', ip: '10.0.0.2' })).statusCode).toBe(403);
    expect((await send(form({ email: 'x4@example.com' }), { origin: null, secret: 'n8n-shared-secret-123', ip: '10.0.0.2' })).statusCode).toBe(201);
  });

  it('refuses a file that is not really a CV, a missing CV and bad details', async () => {
    const exe = await send(form({ email: 'y1@example.com' }), { file: { name: 'cv.pdf', data: Buffer.from('MZ\x90\x00 not a pdf at all......') }, ip: '10.0.0.3' });
    expect(exe.statusCode).toBe(400);
    expect(exe.json().message).toMatch(/PDF, Word/);
    expect((await send(form({ email: 'y2@example.com' }), { file: null, ip: '10.0.0.3' })).json().message).toMatch(/resume/);
    expect((await send(form({ email: 'not-an-email' }), { ip: '10.0.0.3' })).statusCode).toBe(400);
    expect((await send('{broken', { ip: '10.0.0.4' })).statusCode).toBe(400);
  });

  it('answers the browser preflight for the website only', async () => {
    const ok = await app.inject({ method: 'OPTIONS', url: '/v1/hooks/apply', headers: { origin: SITE, 'access-control-request-method': 'POST' } });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(SITE);
    const bad = await app.inject({ method: 'OPTIONS', url: '/v1/hooks/apply', headers: { origin: 'https://evil.example' } });
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('limits how often one address can apply', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await send(form({ email: `burst${i}@example.com` }), { ip: '10.0.0.9' })).statusCode);
    expect(codes.slice(0, 5).every((c) => c === 201)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });

  it('does not rate-limit n8n forwarding with the shared secret (all applicants come from its one address)', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await send(form({ email: `n8n${i}@example.com` }), { origin: null, secret: 'n8n-shared-secret-123', ip: '10.0.0.20' })).statusCode);
    expect(codes.every((c) => c === 201)).toBe(true);
  });

  it('skips the n8n notification email for an application that already came in directly', async () => {
    await database.db.insert(inboxConnections).values({ orgId, email: 'hr@example.com', refreshTokenEnc: 'unused-with-fakes', searchQuery: DEFAULT_GMAIL_QUERY, earliestDate: testYmd(-6), status: 'active' });
    const callsBefore = world.ai.calls.length;
    world.inbox.add({ id: 'n8n-1', from: 'EyeLevel <tmmnotifyacc@gmail.com>', subject: 'New Application: Video Editor', date: new Date(now.getTime() + 60_000), text: 'Name: Kiran Kumar\nEmail: kiran@example.com\nPhone: +91 98765 43210', attachments: [] });
    const r = await runIntake(deps, orgId);
    expect(r).toMatchObject({ added: 0, skipped: 1 });
    expect(world.ai.calls.length).toBe(callsBefore); // no AI spent on the duplicate
    const [s] = await database.db.select().from(skippedMessages).where(eq(skippedMessages.externalRef, 'n8n-1'));
    expect(s!.reason).toMatch(/website form/);
  });

  it('does not add the direct forward when the email version was read first', async () => {
    world.ai.respond = () => ({ name: 'Lakshmi Iyer', email: 'lakshmi@example.com', phone: '9000011111', role_applied: 'Video Editor', fit_score: 6, is_application: true });
    world.inbox.add({ id: 'n8n-2', from: 'EyeLevel <tmmnotifyacc@gmail.com>', subject: 'New Application: Video Editor', date: new Date(now.getTime() + 120_000), text: 'Name: Lakshmi Iyer\nEmail: lakshmi@example.com', attachments: [] });
    expect((await runIntake(deps, orgId)).added).toBe(1);
    const before = (await database.db.select().from(applications).where(eq(applications.orgId, orgId))).length;
    const res = await send(form({ firstName: 'Lakshmi', lastName: 'Iyer', email: 'Lakshmi@example.com' }), { origin: null, secret: 'n8n-shared-secret-123', ip: '10.0.0.30' });
    expect(res.json()).toEqual({ ok: true });
    expect((await database.db.select().from(applications).where(eq(applications.orgId, orgId))).length).toBe(before);
  });
});
