// Duplicate candidates: someone who applied again with another email and number is flagged by their full name (and
// records sharing an email or phone, after a hand edit); an owner merges the two into one. Team leaders do not see
// the flag and cannot merge.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { applications, auditLog, candidates, memberships, openDatabase, positions, users, type Database } from '@eyelevel/db';
import { MemoryStorage, createApplication, fakeProviders, fakeWorld, getSection, makeDeps, putSection, type Deps } from '@eyelevel/services';
import { buildApp } from '../src/app.ts';
import { loadEnv } from '../src/env.ts';
import { hashPassword } from '../src/auth/password.ts';
import { bootstrapOrg } from '../src/services/bootstrap.ts';

const ORIGIN = 'http://localhost:4000';
let database: Database;
let app: FastifyInstance;
let deps: Deps;
let orgId: string;
let ownerId: string;
let leaderId: string;
let positionId: string;
const sys = () => ({ orgId, userId: ownerId });

async function login(email: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { origin: ORIGIN }, payload: { email, password } });
  const cookie = `el_session=${r.cookies.find((c) => c.name === 'el_session')!.value}`;
  return {
    get: (url: string) => app.inject({ method: 'GET', url: `/v1${url}`, headers: { origin: ORIGIN, cookie } }),
    post: (url: string, payload?: unknown) => app.inject({ method: 'POST', url: `/v1${url}`, headers: { origin: ORIGIN, cookie }, payload: payload as never }),
  };
}

const apply = (name: string, email: string | null, phone: string | null, extra: { city?: string } = {}) =>
  createApplication(database.db, sys(), { name, email, phone, roleApplied: 'Graphic Designer', positionId, source: 'manual', ...extra });
const candidateOf = async (applicationId: string) => (await database.db.select().from(applications).where(eq(applications.id, applicationId)))[0]!.candidateId;

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: ORIGIN } as NodeJS.ProcessEnv);
  const world = fakeWorld();
  deps = makeDeps(database.db, env, { providers: fakeProviders(world), storage: new MemoryStorage(), log: () => {} });
  app = await buildApp({ db: database.db, env, logger: false, deps });
  const r = await bootstrapOrg(database.db, { orgName: 'EyeLevel Growth Studio', orgSlug: 'eyelevel', owner: { email: 'owner@example.com', name: 'Akmal Billekar', password: 'owner-password-1' } });
  orgId = r.orgId;
  ownerId = r.ownerUserId;
  const [t] = await database.db.insert(users).values({ email: 'leader@example.com', name: 'Thanujaa S', passwordHash: await hashPassword('leader-password-1') }).returning();
  leaderId = t!.id;
  await database.db.insert(memberships).values({ orgId, userId: leaderId, role: 'recruiter' });
  const [pos] = await database.db.insert(positions).values({ orgId, title: 'Graphic Designer', status: 'open', ownerUserId: leaderId, matchKeywords: ['designer'] }).returning();
  positionId = pos!.id;
  const ai = await getSection(database.db, orgId, 'ai');
  await putSection(database.db, sys(), 'ai', { ...ai, autoScore: false });
});

afterAll(async () => {
  await app.close();
  await database.close();
});

describe('duplicate candidates', () => {
  it('a second application with the same email joins the same candidate (no duplicate to merge)', async () => {
    const a = await apply('Arjun Mehta', 'arjun@example.com', null);
    const b = await apply('Arjun M', 'ARJUN@example.com', '9876500001');
    expect(await candidateOf(a)).toBe(await candidateOf(b));
  });

  it('flags the same full name with another email and number, and not a first name alone', async () => {
    const owner = await login('owner@example.com', 'owner-password-1');
    const first = await apply('Divya  Raman', 'divya.r@example.com', '9876500010', { city: 'Chennai' });
    const second = await apply('divya raman', 'divya.work@example.com', null);
    await apply('Divya', 'divya.solo@example.com', null);
    await apply('Divya', 'divya.other@example.com', null);

    const detail = (await owner.get(`/applications/${second}`)).json();
    expect(detail.duplicates).toHaveLength(1);
    expect(detail.duplicates[0]).toMatchObject({ id: await candidateOf(first), matchedOn: ['name'], phone: '9876500010' });
    expect(detail.duplicates[0].applications).toHaveLength(1);

    const list = (await owner.get(`/applications?q=divya&limit=50`)).json();
    const flag = (email: string) => list.items.find((i: { candidate: { email: string } }) => i.candidate.email === email).possibleDuplicate;
    expect(flag('divya.r@example.com')).toBe(true);
    expect(flag('divya.work@example.com')).toBe(true);
    expect(flag('divya.solo@example.com')).toBe(false); // "Divya" alone is not enough
  });

  it('flags two records that share a phone after a hand edit', async () => {
    const owner = await login('owner@example.com', 'owner-password-1');
    const a = await apply('Rohit Kumar', 'rohit.k@example.com', '9876500020');
    const b = await apply('R Kumar', 'rk@example.com', '9876500021');
    await database.db.update(candidates).set({ phone: '9876500020' }).where(eq(candidates.id, await candidateOf(b)));
    const detail = (await owner.get(`/applications/${a}`)).json();
    expect(detail.duplicates.map((d: { matchedOn: string[] }) => d.matchedOn)).toEqual([['phone']]);
  });

  it('merges: applications move over, empty details are filled, the other record is gone, and it is audited', async () => {
    const owner = await login('owner@example.com', 'owner-password-1');
    const keepApp = await apply('Salma Begum', 'salma@example.com', null);
    const fromApp = await apply('Salma Begum', 'salma.b@example.com', '9876500030', { city: 'Madurai' });
    const keep = await candidateOf(keepApp);
    const from = await candidateOf(fromApp);

    const r = await owner.post(`/candidates/${keep}/merge`, { fromId: from });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ moved: 1 });

    expect(await candidateOf(fromApp)).toBe(keep);
    const [kept] = await database.db.select().from(candidates).where(eq(candidates.id, keep));
    expect(kept).toMatchObject({ email: 'salma@example.com', phone: '9876500030', city: 'Madurai' });
    expect(await database.db.select().from(candidates).where(eq(candidates.id, from))).toHaveLength(0);
    const [log] = await database.db.select().from(auditLog).where(eq(auditLog.action, 'candidate.merged'));
    expect(log).toMatchObject({ entityId: keep, actorUserId: ownerId });

    // now one person with two applications, and no longer a duplicate
    const detail = (await owner.get(`/applications/${keepApp}`)).json();
    expect(detail.duplicates).toEqual([]);
    expect(detail.otherApplications.map((o: { id: string }) => o.id)).toEqual([fromApp]);
    expect(detail.otherApplications[0].positionId).toBe(positionId);
  });

  it('refuses to merge a record into itself, or one that does not exist', async () => {
    const owner = await login('owner@example.com', 'owner-password-1');
    const id = await candidateOf(await apply('Karthik Raja', 'karthik@example.com', null));
    expect((await owner.post(`/candidates/${id}/merge`, { fromId: id })).statusCode).toBe(400);
    expect((await owner.post(`/candidates/${id}/merge`, { fromId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404);
  });

  it('team leaders see no duplicate flag and cannot merge', async () => {
    const leader = await login('leader@example.com', 'leader-password-1');
    const a = await apply('Meera Iyer', 'meera@example.com', null);
    const b = await apply('Meera Iyer', 'meera.i@example.com', null);
    const detail = (await leader.get(`/applications/${a}`)).json();
    expect(detail.duplicates).toEqual([]);
    const list = (await leader.get(`/applications?q=meera`)).json();
    expect(list.items.every((i: { possibleDuplicate: boolean }) => !i.possibleDuplicate)).toBe(true);
    const r = await leader.post(`/candidates/${await candidateOf(a)}/merge`, { fromId: await candidateOf(b) });
    expect(r.statusCode).toBe(403);
    expect(await candidateOf(b)).not.toBe(await candidateOf(a));
  });
});
