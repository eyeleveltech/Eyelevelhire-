// A team leader (recruiter) sees every candidate assigned to them, whatever the AI score, but not other teams'.
// Their new-candidate alerts (email and WhatsApp) go only for the candidates the AI recommends (Proceed).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { aiEvaluations, memberships, openDatabase, positions, queue, users, type Database } from '@eyelevel/db';
import { MemoryStorage, createApplication, fakeProviders, fakeWorld, getSection, makeDeps, moveStage, putSection, type Deps, type FakeWorld } from '@eyelevel/services';
import { buildHandlers, startWorker, type RunningWorker } from '@eyelevel/worker';
import { buildApp } from '../src/app.ts';
import { hashPassword } from '../src/auth/password.ts';
import { loadEnv } from '../src/env.ts';
import { bootstrapOrg } from '../src/services/bootstrap.ts';
import { testAt } from './clock.ts';

const ORIGIN = 'http://localhost:4000';
let database: Database;
let app: FastifyInstance;
let deps: Deps;
let world: FakeWorld;
let worker: RunningWorker;
let orgId: string;
let ownerId: string;
let leaderId: string;
let otherLeaderId: string;
const now = testAt(0, '05:30');
const drain = () => worker.drain(now);
const sys = () => ({ orgId, userId: ownerId });
const ids: Record<string, string> = {};

type Rec = 'proceed' | 'hold' | 'reject';
async function scored(name: string, positionId: string, ...recs: Rec[]) {
  const id = await createApplication(database.db, sys(), { name, email: `${name.split(' ')[0]!.toLowerCase()}@example.com`, phone: null, roleApplied: 'Social Media Intern', positionId, source: 'manual' });
  for (const [i, r] of recs.entries()) {
    const score = r === 'proceed' ? 8 : r === 'hold' ? 6 : 3;
    await database.db.insert(aiEvaluations).values({ orgId, applicationId: id, model: 'test', score, mustHavesMet: true, recommendation: r, why: `${r} ${i}`, createdAt: new Date(now.getTime() - (10 - i) * 60_000) });
  }
  await moveStage(database.db, sys(), id, 'ai_scored');
  return id;
}

async function login(email: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { origin: ORIGIN }, payload: { email, password } });
  const cookie = `el_session=${r.cookies.find((c) => c.name === 'el_session')!.value}`;
  return {
    get: (url: string) => app.inject({ method: 'GET', url: `/v1${url}`, headers: { origin: ORIGIN, cookie } }),
    post: (url: string, payload?: unknown) => app.inject({ method: 'POST', url: `/v1${url}`, headers: { origin: ORIGIN, cookie }, payload: payload as never }),
  };
}

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: ORIGIN } as NodeJS.ProcessEnv);
  world = fakeWorld();
  deps = makeDeps(database.db, env, { providers: fakeProviders(world), storage: new MemoryStorage(), now: () => now, log: () => {} });
  app = await buildApp({ db: database.db, env, logger: false, deps });
  worker = startWorker({ db: database.db, handlers: buildHandlers(deps), log: () => {} }, { autostart: false });
  const r = await bootstrapOrg(database.db, { orgName: 'EyeLevel Growth Studio', orgSlug: 'eyelevel', owner: { email: 'owner@example.com', name: 'Akmal Billekar', password: 'owner-password-1' } });
  orgId = r.orgId;
  ownerId = r.ownerUserId;
  const hash = await hashPassword('leader-password-1');
  const [t] = await database.db.insert(users).values({ email: 'thanujaa@example.com', name: 'Thanujaa S', passwordHash: hash }).returning();
  const [m] = await database.db.insert(users).values({ email: 'meera@example.com', name: 'Meera K', passwordHash: hash }).returning();
  leaderId = t!.id;
  otherLeaderId = m!.id;
  await database.db.insert(memberships).values([
    { orgId, userId: leaderId, role: 'recruiter' },
    { orgId, userId: otherLeaderId, role: 'recruiter' },
  ]);
  const [social] = await database.db.insert(positions).values({ orgId, title: 'Social Media Intern', status: 'open', ownerUserId: leaderId, matchKeywords: ['social'] }).returning();
  const [dev] = await database.db.insert(positions).values({ orgId, title: 'Developer', status: 'open', ownerUserId: otherLeaderId, matchKeywords: ['developer'] }).returning();
  const ai = await getSection(database.db, orgId, 'ai');
  await putSection(database.db, sys(), 'ai', { ...ai, autoScore: false });
  const automation = await getSection(database.db, orgId, 'automation');
  await putSection(database.db, sys(), 'automation', { ...automation, emailsEnabled: true, leadEmails: { enabled: true, digestOver: 3 } });

  ids.good = await scored('Priya Kumar', social!.id, 'proceed');
  ids.hold = await scored('Ravi Mohan', social!.id, 'hold');
  ids.low = await scored('Kavya Nair', social!.id, 'reject');
  ids.downgraded = await scored('Arun Das', social!.id, 'proceed', 'reject'); // scored again: the latest counts
  ids.handPicked = await scored('Divya Rao', social!.id, 'reject');
  ids.otherTeam = await scored('Sanjay Iyer', dev!.id, 'proceed');
  await drain();
  await moveStage(database.db, sys(), ids.handPicked, 'shortlisted', 'HR passes this one on');
  await drain();
});

afterAll(async () => {
  await worker?.stop();
  await app?.close();
  await database?.close();
});

describe('what a team leader sees', () => {
  it('every candidate assigned to them, whatever the AI said; not other teams\' candidates', async () => {
    const t = await login('thanujaa@example.com', 'leader-password-1');
    const list = (await t.get('/applications?limit=100')).json();
    expect(list.items.map((i: { candidate: { name: string } }) => i.candidate.name).sort()).toEqual(['Arun Das', 'Divya Rao', 'Kavya Nair', 'Priya Kumar', 'Ravi Mohan']);
  });

  it('can open and work a low-scored candidate of theirs, but another team\'s candidate does not exist for them', async () => {
    const t = await login('thanujaa@example.com', 'leader-password-1');
    for (const key of ['good', 'hold', 'low', 'downgraded'] as const) {
      expect((await t.get(`/applications/${ids[key]}`)).statusCode).toBe(200);
    }
    expect((await t.get(`/applications/${ids.otherTeam}`)).statusCode).toBe(404);
    expect((await t.post(`/applications/${ids.otherTeam}/stage`, { to: 'shortlisted' })).statusCode).toBe(404);
    expect((await t.post(`/applications/${ids.otherTeam}/resend`, { kind: 'invitation' })).statusCode).toBe(404);
    expect((await t.post(`/applications/${ids.otherTeam}/link`)).statusCode).toBe(404);
    expect((await t.post(`/applications/${ids.otherTeam}/rescore`)).statusCode).toBe(404);
    expect((await t.post('/applications/bulk/stage', { ids: [ids.otherTeam, ids.low], to: 'rejected' })).json()).toMatchObject({ moved: 1, skipped: [{ id: ids.otherTeam }] });
    await moveStage(database.db, sys(), ids.low!, 'ai_scored', 'back for the next test');
  });

  it('their dashboard counts only their own candidates', async () => {
    const t = await login('thanujaa@example.com', 'leader-password-1');
    const d = (await t.get('/dashboard')).json();
    expect(d.needsReview).toBe(4); // Priya, Ravi, Kavya, Arun; not Sanjay (other team)
    expect(d.stageCounts.shortlisted + d.stageCounts.screening_sent).toBe(1); // Divya
  });

  it('the owner still sees everyone', async () => {
    const o = await login('owner@example.com', 'owner-password-1');
    expect((await o.get('/applications?limit=100')).json().items).toHaveLength(6);
    expect((await o.get('/dashboard')).json().needsReview).toBe(5);
  });
});

describe('new candidate alerts to the team leader', () => {
  it('go only for candidates the AI recommends', async () => {
    await queue.enqueue(database.db, { name: 'leads.flush', orgId, payload: { ownerUserId: leaderId }, runAt: now, dedupeKey: 'flush-test' });
    await drain();
    const mine = world.mailer.to('thanujaa@example.com');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.subject).toContain('Priya Kumar');
  });
});
