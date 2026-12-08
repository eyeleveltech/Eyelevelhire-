// The rejection message: a polite email (and WhatsApp) to candidates moved to Rejected or Not selected, after the set
// delay. Off by default; once per application; nothing goes out when it is reopened first, or when whoever rejected
// chose not to send it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { messages, openDatabase, positions, type Database } from '@eyelevel/db';
import { MemoryStorage, createApplication, fakeProviders, fakeWorld, getSection, makeDeps, moveStage, putSection, type Deps, type FakeWorld } from '@eyelevel/services';
import { buildHandlers, startWorker, type RunningWorker } from '@eyelevel/worker';
import { buildApp } from '../src/app.ts';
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
let positionId: string;
let cookie = '';
let now = testAt(0, '05:30'); // 11:00 in Chennai, a weekday
const advance = (hours: number) => {
  now = new Date(now.getTime() + hours * 3600_000);
};
const drain = () => worker.drain(now);
const sys = () => ({ orgId, userId: ownerId });
const mailsTo = (email: string) => world.mailer.to(email).filter((m) => m.subject.startsWith('Your application for'));
const rowsFor = (applicationId: string) => database.db.select().from(messages).where(and(eq(messages.applicationId, applicationId), eq(messages.templateKey, 'rejection')));
const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url: `/v1${url}`, headers: { origin: ORIGIN, cookie }, payload: payload as never });

async function setRejection(enabled: boolean, afterHours = 24) {
  const a = await getSection(database.db, orgId, 'automation');
  await putSection(database.db, sys(), 'automation', { ...a, emailsEnabled: true, rejection: { enabled, afterHours } });
}

let n = 0;
async function scored(email: string, phone: string | null = null) {
  n++;
  const id = await createApplication(database.db, sys(), { name: `Kavya Nair ${n}`, email, phone, roleApplied: 'Graphic Designer', positionId, source: 'manual' });
  await drain();
  await moveStage(database.db, sys(), id, 'ai_scored');
  await drain();
  return id;
}

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: ORIGIN } as NodeJS.ProcessEnv);
  world = fakeWorld();
  world.connected.whatsapp = true;
  deps = makeDeps(database.db, env, { providers: fakeProviders(world), storage: new MemoryStorage(), now: () => now, log: () => {} });
  app = await buildApp({ db: database.db, env, logger: false, deps });
  worker = startWorker({ db: database.db, handlers: buildHandlers(deps), log: () => {} }, { autostart: false });
  const r = await bootstrapOrg(database.db, { orgName: 'EyeLevel Growth Studio', orgSlug: 'eyelevel', owner: { email: 'owner@example.com', name: 'Akmal Billekar', password: 'owner-password-1' } });
  orgId = r.orgId;
  ownerId = r.ownerUserId;
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { origin: ORIGIN }, payload: { email: 'owner@example.com', password: 'owner-password-1' } });
  cookie = `el_session=${login.cookies.find((c) => c.name === 'el_session')!.value}`;
  const [pos] = await database.db.insert(positions).values({ orgId, title: 'Graphic Designer', status: 'open', matchKeywords: ['designer'] }).returning();
  positionId = pos!.id;
  const ai = await getSection(database.db, orgId, 'ai');
  await putSection(database.db, sys(), 'ai', { ...ai, autoScore: false });
});

beforeEach(async () => {
  now = testAt(0, '05:30');
  await setRejection(true, 24);
});

afterAll(async () => {
  await worker?.stop();
  await app?.close();
  await database?.close();
});

describe('the rejection message', () => {
  it('is off by default', async () => {
    const fresh = (await import('@eyelevel/core')).defaultSettings().automation;
    expect(fresh.rejection).toEqual({ enabled: false, afterHours: 24 });
  });

  it('goes out once, after the delay, by email and WhatsApp', async () => {
    const id = await scored('kavya1@example.com', '98765 00001');
    expect((await post(`/applications/${id}/stage`, { to: 'rejected' })).statusCode).toBe(200);
    await drain();
    expect(mailsTo('kavya1@example.com')).toHaveLength(0); // not before the delay
    advance(25);
    await drain();
    const mails = mailsTo('kavya1@example.com');
    expect(mails).toHaveLength(1);
    expect(mails[0]!.html).toContain('not to move forward');
    expect(mails[0]!.html).toContain('Thank you for applying');
    expect(world.whatsapp.to('919876500001').map((m) => m.name)).toEqual(['el_application_update']);
    expect(world.whatsapp.to('919876500001')[0]!.params).toEqual(['Kavya', 'Graphic Designer']);
    // reopened and rejected again: not a second time
    await moveStage(database.db, sys(), id, 'ai_scored');
    await moveStage(database.db, sys(), id, 'rejected');
    await drain();
    advance(25);
    await drain();
    expect(mailsTo('kavya1@example.com')).toHaveLength(1);
  });

  it('is not sent when the candidate is reopened before the delay', async () => {
    const id = await scored('kavya2@example.com');
    await post(`/applications/${id}/stage`, { to: 'rejected' });
    await drain();
    advance(2);
    await moveStage(database.db, sys(), id, 'shortlisted');
    advance(25);
    await drain();
    expect(mailsTo('kavya2@example.com')).toHaveLength(0);
  });

  it('is not sent when whoever rejected chose not to, one or several at once', async () => {
    const one = await scored('kavya3@example.com', '98765 00003');
    await post(`/applications/${one}/stage`, { to: 'rejected', notify: false });
    const [a, b] = [await scored('kavya4@example.com'), await scored('kavya5@example.com')];
    expect((await post('/applications/bulk/stage', { ids: [a, b], to: 'rejected', notify: false })).json()).toMatchObject({ moved: 2 });
    await drain();
    advance(25);
    await drain();
    for (const e of ['kavya3@example.com', 'kavya4@example.com', 'kavya5@example.com']) expect(mailsTo(e)).toHaveLength(0);
    expect(world.whatsapp.to('919876500003')).toHaveLength(0);
    expect((await rowsFor(one))[0]).toMatchObject({ status: 'skipped', error: expect.stringContaining('chosen when the candidate was rejected') });
  });

  it('says "interview" for Not selected, and waits for the sending window', async () => {
    await setRejection(true, 0);
    const id = await scored('kavya6@example.com');
    for (const s of ['shortlisted', 'interview_booked', 'interviewed'] as const) await moveStage(database.db, sys(), id, s);
    now = testAt(0, '17:00'); // 22:30 in Chennai: outside the window
    await post(`/applications/${id}/stage`, { to: 'not_selected' });
    await drain();
    expect(mailsTo('kavya6@example.com')).toHaveLength(0);
    advance(10); // next morning
    await drain();
    const mails = mailsTo('kavya6@example.com');
    expect(mails).toHaveLength(1);
    expect(mails[0]!.html).toContain('taking the time to meet us and interview');
  });

  it('sends nothing when it is off', async () => {
    await setRejection(false);
    const id = await scored('kavya7@example.com');
    await post(`/applications/${id}/stage`, { to: 'rejected' });
    advance(48);
    await drain();
    expect(mailsTo('kavya7@example.com')).toHaveLength(0);
    expect(await rowsFor(id)).toHaveLength(0);
  });

  it('keeps settings saved by an older page (without the new keys) working', async () => {
    const a = await getSection(database.db, orgId, 'automation');
    const { rejection: _r, ...old } = a;
    const r = await app.inject({ method: 'PUT', url: '/v1/settings/automation', headers: { origin: ORIGIN, cookie }, payload: { ...old, whatsapp: { screeningLink: true, reminders: true, booking: true, team: true } } });
    expect(r.statusCode).toBe(200);
    const after = await getSection(database.db, orgId, 'automation');
    expect(after.whatsapp.rejection).toBe(true);
    expect(after.rejection).toEqual({ enabled: false, afterHours: 24 });
  });
});
