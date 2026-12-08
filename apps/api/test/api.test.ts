import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { auditLog, openDatabase, tasks, type Database } from '@eyelevel/db';
import { buildHandlers, startWorker } from '@eyelevel/worker';
import { MemoryStorage, fakeProviders, fakeWorld, makeDeps } from '@eyelevel/services';
import { buildApp } from '../src/app.ts';
import { loadEnv } from '../src/env.ts';
import { bootstrapOrg, importRoles, parseRolesTxt } from '../src/services/bootstrap.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROLES_TXT = path.join(here, '..', '..', '..', 'scripts', 'roles.txt');
const ORIGIN = 'http://localhost:4000';

let database: Database;
let app: FastifyInstance;
let orgId: string;
let ownerUserId: string;

async function login(email: string, password: string) {
  const res = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { origin: ORIGIN }, payload: { email, password } });
  const c = res.cookies.find((x) => x.name === 'el_session');
  return { res, cookie: c ? `el_session=${c.value}` : '' };
}

function as(cookie: string) {
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { cookie, origin: ORIGIN }, payload: payload as never });
  return {
    get: (url: string) => call('GET', url),
    post: (url: string, body?: unknown) => call('POST', url, body ?? {}),
    put: (url: string, body: unknown) => call('PUT', url, body),
    patch: (url: string, body: unknown) => call('PATCH', url, body),
    del: (url: string) => call('DELETE', url),
  };
}

let owner: ReturnType<typeof as>;

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: ORIGIN } as NodeJS.ProcessEnv);
  const deps = makeDeps(database.db, env, { providers: fakeProviders(fakeWorld()), storage: new MemoryStorage(), log: () => {} });
  app = await buildApp({ db: database.db, env, logger: false, deps });
  const r = await bootstrapOrg(database.db, { orgName: 'EyeLevel Growth Studio', orgSlug: 'eyelevel', owner: { email: 'Akmal@Example.com', name: 'Akmal Billekar', password: 'owner-password-1' } });
  orgId = r.orgId;
  ownerUserId = r.ownerUserId;
  await importRoles(database.db, orgId, parseRolesTxt(readFileSync(ROLES_TXT, 'utf8')));
  owner = as((await login('akmal@example.com', 'owner-password-1')).cookie);
});

afterAll(async () => {
  await app?.close();
  await database?.close();
});

describe('auth', () => {
  it('answers health checks without login', async () => {
    expect((await app.inject({ method: 'GET', url: '/healthz' })).json()).toEqual({ ok: true });
  });
  it('refuses data without a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/applications' })).statusCode).toBe(401);
  });
  it('refuses a wrong password with the same message as an unknown email', async () => {
    const a = await login('akmal@example.com', 'nope-nope-nope');
    const b = await login('nobody@example.com', 'nope-nope-nope');
    expect(a.res.statusCode).toBe(401);
    expect(b.res.json().message).toBe(a.res.json().message);
  });
  it('logs in with a case-insensitive email and reports the role', async () => {
    const me = (await owner.get('/v1/auth/me')).json();
    expect(me.role).toBe('owner');
    expect(me.org.name).toBe('EyeLevel Growth Studio');
    expect(me.permissions).toContain('settings.write');
  });
  it('blocks a cross-site request even with a valid session', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/applications', headers: { origin: 'https://evil.example', cookie: (await login('akmal@example.com', 'owner-password-1')).cookie }, payload: { name: 'X Y', email: 'x@y.com' } });
    expect(res.statusCode).toBe(403);
  });
  it('logout ends the session', async () => {
    const s = as((await login('akmal@example.com', 'owner-password-1')).cookie);
    expect((await s.post('/v1/auth/logout')).statusCode).toBe(200);
    expect((await s.get('/v1/auth/me')).statusCode).toBe(401);
  });
});

describe('settings', () => {
  it('returns today’s behaviour as defaults', async () => {
    const s = (await owner.get('/v1/settings')).json();
    expect(s.company.timezone).toBe('Asia/Kolkata');
    expect(s.scheduling.seatsPerSlot).toBe(10);
    expect(s.automation.leadEmails.enabled).toBe(false);
    expect(s.ai.proceedAt).toBe(7);
  });
  it('validates and saves a section, with an audit entry', async () => {
    const cur = (await owner.get('/v1/settings')).json().automation;
    const bad = await owner.put('/v1/settings/automation', { ...cur, sendWindowStartHour: 22, sendWindowEndHour: 6 });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().issues[0].path).toBe('sendWindowEndHour');
    const ok = await owner.put('/v1/settings/automation', { ...cur, reminder1: { enabled: true, afterHours: 36 } });
    expect(ok.statusCode).toBe(200);
    expect((await owner.get('/v1/settings')).json().automation.reminder1.afterHours).toBe(36);
    const logs = await database.db.select().from(auditLog).where(eq(auditLog.action, 'settings.updated'));
    expect(logs.length).toBe(1);
    expect((logs[0]!.before as { reminder1: { afterHours: number } }).reminder1.afterHours).toBe(24);
  });
  it('rejects an unknown section', async () => {
    expect((await owner.put('/v1/settings/billing', {})).statusCode).toBe(400);
  });
});

describe('jobs', () => {
  it('imported scripts/roles.txt with screening questions and must-haves', async () => {
    const list = (await owner.get('/v1/positions')).json() as { title: string; screeningQuestion: string; mustHaves: string }[];
    expect(list.length).toBe(13);
    const fe = list.find((p) => p.title === 'Frontend Developer Intern')!;
    expect(fe.screeningQuestion).toMatch(/website or app/);
    expect(fe.mustHaves).toMatch(/GitHub/);
    expect(list.find((p) => p.title === 'Video Editor')!.mustHaves).toMatch(/showreel/);
  });
  it('an edit changes only the fields sent', async () => {
    const created = (await owner.post('/v1/positions', { title: 'SEO Intern', description: 'Keyword research.' })).json();
    const edited = (await owner.patch(`/v1/positions/${created.id}`, { status: 'closed' })).json();
    expect(edited.status).toBe('closed');
    expect(edited.description).toBe('Keyword research.');
  });
  it('refuses a duplicate title', async () => {
    expect((await owner.post('/v1/positions', { title: 'Video Editor' })).statusCode).toBe(409);
  });
});

describe('team and permissions', () => {
  let recruiter: ReturnType<typeof as>;
  let recruiterUserId: string;

  it('adds a recruiter with a temporary password that must be changed', async () => {
    const res = await owner.post('/v1/members', { email: 'priya@example.com', name: 'Priya', role: 'recruiter', phone: '+91 98765 43210' });
    expect(res.statusCode).toBe(201);
    const { tempPassword, userId } = res.json();
    recruiterUserId = userId;
    const s = await login('priya@example.com', tempPassword);
    expect(s.res.json().mustChangePassword).toBe(true);
    recruiter = as(s.cookie);
    expect((await recruiter.get('/v1/applications')).json().error).toBe('password_change_required');
    expect((await recruiter.post('/v1/auth/password', { current: tempPassword, next: 'short' })).statusCode).toBe(400);
    expect((await recruiter.post('/v1/auth/password', { current: tempPassword, next: 'priya-new-password' })).statusCode).toBe(200);
    expect((await recruiter.get('/v1/applications')).statusCode).toBe(200);
  });
  it('recruiters cannot change settings or the team', async () => {
    const cur = (await owner.get('/v1/settings')).json().ai;
    expect((await recruiter.put('/v1/settings/ai', cur)).statusCode).toBe(403);
    expect((await recruiter.post('/v1/members', { email: 'x@example.com', name: 'X', role: 'viewer' })).statusCode).toBe(403);
  });
  it('an admin cannot create an owner, and the last owner cannot be removed', async () => {
    const adminRes = (await owner.post('/v1/members', { email: 'admin@example.com', name: 'Admin', role: 'admin' })).json();
    const a = await login('admin@example.com', adminRes.tempPassword);
    const admin = as(a.cookie);
    await admin.post('/v1/auth/password', { current: adminRes.tempPassword, next: 'admin-new-password' });
    expect((await admin.post('/v1/members', { email: 'o2@example.com', name: 'O2', role: 'owner' })).statusCode).toBe(403);
    const members = (await owner.get('/v1/members')).json() as { id: string; role: string }[];
    const ownerMembership = members.find((m) => m.role === 'owner')!;
    expect((await owner.del(`/v1/members/${ownerMembership.id}`)).statusCode).toBe(400);
  });
  it('removing a member signs them out at once', async () => {
    const members = (await owner.get('/v1/members')).json() as { id: string; userId: string }[];
    const m = members.find((x) => x.userId === recruiterUserId)!;
    expect((await owner.del(`/v1/members/${m.id}`)).statusCode).toBe(200);
    expect((await recruiter.get('/v1/auth/me')).statusCode).toBe(401);
  });
});

describe('applications', () => {
  let appId: string;

  it('adds a candidate by hand, matches the job and assigns the fallback recruiter', async () => {
    const res = await owner.post('/v1/applications', { name: 'Ravi Kumar', email: 'Ravi@Example.com', phone: '98765 11111', roleApplied: 'Video Editor (full time)' });
    expect(res.statusCode).toBe(201);
    appId = res.json().id;
    const detail = (await owner.get(`/v1/applications/${appId}`)).json();
    expect(detail.stage).toBe('received');
    expect(detail.ownerUserId).toBe(ownerUserId);
    expect(detail.positionId).not.toBeNull();
    expect(detail.candidate.email).toBe('ravi@example.com');
    expect(detail.history.map((h: { toStage: string }) => h.toStage)).toEqual(['received']);
  });

  it('recognises the same person applying again', async () => {
    const second = (await owner.post('/v1/applications', { name: 'Ravi K', phone: '+91 9876511111', roleApplied: 'Social Media Intern' })).json();
    const d = (await owner.get(`/v1/applications/${second.id}`)).json();
    expect(d.otherApplications.map((o: { id: string }) => o.id)).toEqual([appId]);
  });

  it('follows the lifecycle and refuses impossible moves', async () => {
    expect((await owner.post(`/v1/applications/${appId}/stage`, { to: 'shortlisted' })).json()).toEqual({ from: 'received', to: 'shortlisted' });
    const bad = await owner.post(`/v1/applications/${appId}/stage`, { to: 'hired' });
    expect(bad.statusCode).toBe(409);
    expect(bad.json().error).toBe('invalid_transition');
  });

  it('lists with filters and search', async () => {
    const shortlisted = (await owner.get('/v1/applications?stage=shortlisted')).json();
    expect(shortlisted.items.map((i: { id: string }) => i.id)).toEqual([appId]);
    expect((await owner.get('/v1/applications?q=ravi')).json().items.length).toBe(2);
    expect((await owner.get('/v1/applications?stage=nonsense')).statusCode).toBe(400);
  });

  it('queues work for the worker in the same transaction, and the worker runs it', async () => {
    const queued = await database.db.select().from(tasks).where(eq(tasks.status, 'queued'));
    expect(queued.map((t) => t.name).sort()).toEqual(['application.created', 'application.created', 'application.stage_changed']);
    const logs: string[] = [];
    const worker = startWorker({ db: database.db, handlers: buildHandlers(app.deps), log: (m) => logs.push(m) }, { autostart: false });
    expect(await worker.drain()).toBeGreaterThanOrEqual(3); // the automations queue follow-up tasks of their own
    await worker.stop();
    expect((await database.db.select().from(tasks).where(eq(tasks.status, 'failed'))).length).toBe(0);
    expect((await database.db.select().from(tasks).where(eq(tasks.status, 'done'))).length).toBeGreaterThanOrEqual(3);
  });

  it('notes and reassignment are recorded', async () => {
    expect((await owner.post(`/v1/applications/${appId}/notes`, { body: 'Strong reel, call back Monday.' })).statusCode).toBe(201);
    expect((await owner.patch(`/v1/applications/${appId}`, { ownerUserId: '00000000-0000-0000-0000-000000000000' })).statusCode).toBe(400);
    const d = (await owner.get(`/v1/applications/${appId}`)).json();
    expect(d.notes[0].body).toBe('Strong reel, call back Monday.');
  });

  it('interviewers only see candidates they are booked to interview', async () => {
    const r = (await owner.post('/v1/members', { email: 'int@example.com', name: 'Interviewer', role: 'interviewer' })).json();
    const s = await login('int@example.com', r.tempPassword);
    const iv = as(s.cookie);
    await iv.post('/v1/auth/password', { current: r.tempPassword, next: 'interviewer-password' });
    expect((await iv.get('/v1/applications')).json().items).toEqual([]);
    expect((await iv.get(`/v1/applications/${appId}`)).statusCode).toBe(404);
  });
});

describe('bulk reject', () => {
  it('rejects several candidates at once and reports the ones that cannot move', async () => {
    const add = async (name: string, phone: string) => (await owner.post('/v1/applications', { name, phone, roleApplied: 'Graphic Designer' })).json().id as string;
    const a = await add('Bulk One', '90000 00001');
    const b = await add('Bulk Two', '90000 00002');
    const c = await add('Bulk Three', '90000 00003');
    await owner.post(`/v1/applications/${c}/stage`, { to: 'rejected' });

    const res = await owner.post('/v1/applications/bulk/stage', { ids: [a, b, c, a], to: 'rejected', reason: 'No portfolio' });
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r.moved).toBe(2);
    expect(r.skipped.map((s: { id: string }) => s.id)).toEqual([c]);

    const da = (await owner.get(`/v1/applications/${a}`)).json();
    expect(da.stage).toBe('rejected');
    expect(da.history.at(-1)).toMatchObject({ toStage: 'rejected', reason: 'No portfolio' });
    expect((await owner.get(`/v1/applications/${b}`)).json().stage).toBe('rejected');
  });

  it('refuses an empty or oversized selection', async () => {
    expect((await owner.post('/v1/applications/bulk/stage', { ids: [], to: 'rejected' })).statusCode).toBe(400);
    const many = Array.from({ length: 201 }, () => crypto.randomUUID());
    expect((await owner.post('/v1/applications/bulk/stage', { ids: many, to: 'rejected' })).statusCode).toBe(400);
  });
});
