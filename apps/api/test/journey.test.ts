// The whole candidate journey with fake Google / Anthropic / ElevenLabs and a controlled clock:
// inbox -> AI score -> lead email -> shortlist -> Tara link -> conversation -> invitation -> booking -> confirmation,
// calendar and interviewer email -> reschedule -> morning-of reminder. Plus the switches and the safety rules:
// emails off, idempotency, reminders and expiry, seat limits, the webhook signature.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { applications, inboxConnections, memberships, messages, openDatabase, positions, queue, screeningSessions, tasks, users, type Database } from '@eyelevel/db';
import {
  DEFAULT_GMAIL_QUERY,
  MemoryStorage,
  createApplication,
  fakeProviders,
  fakeWorld,
  getSection,
  makeDeps,
  moveStage,
  putSection,
  runIntake,
  saveIntegration,
  scheduleRecurring,
  type Deps,
  type FakeWorld,
} from '@eyelevel/services';
import { buildHandlers, startWorker, type RunningWorker } from '@eyelevel/worker';
import { buildApp } from '../src/app.ts';
import { loadEnv } from '../src/env.ts';
import { bootstrapOrg } from '../src/services/bootstrap.ts';
import { testAt, testYmd } from './clock.ts';

const ORIGIN = 'http://localhost:4000';
let database: Database;
let app: FastifyInstance;
let deps: Deps;
let world: FakeWorld;
let worker: RunningWorker;
let orgId: string;
let ownerId: string;
let recruiterId: string;
let positionId: string;
// a weekday, 10:00 in Chennai (see clock.ts)
let now = testAt(0, '04:30');
const advance = (minutes: number) => {
  now = new Date(now.getTime() + minutes * 60_000);
};
const drain = () => worker.drain(now);
const sys = () => ({ orgId, userId: ownerId });

const PRIYA = {
  name: 'Priya Raman',
  email: 'priya@example.com',
  phone: '+919876543210',
  role_applied: 'Graphic Designer',
  city: 'Chennai',
  fit_score: 8,
  must_haves_met: true,
  why: 'Strong brand portfolio.',
  strengths: 'Branding; Figma',
  gaps: 'Little motion work',
  is_application: true,
  portfolio_links: 'behance.net/priya',
};

async function setSettings(section: 'automation' | 'scheduling' | 'screening', patch: Record<string, unknown>) {
  const current = await getSection(database.db, orgId, section);
  await putSection(database.db, sys(), section, { ...current, ...patch });
}

let ownerCookie = '';
const tokenFrom = (text: string) => /\/c\/([A-Za-z0-9_-]{16,64})/.exec(text)?.[1] ?? '';
const page = (token: string) => app.inject({ method: 'GET', url: `/v1/c/${token}` }).then((r) => r.json());
const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload: payload as never }).then((r) => r.json());
const stageOf = async (id: string) => (await database.db.select({ s: applications.stage }).from(applications).where(eq(applications.id, id)))[0]!.s;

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
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { origin: ORIGIN }, payload: { email: 'owner@example.com', password: 'owner-password-1' } });
  ownerCookie = `el_session=${login.cookies.find((c) => c.name === 'el_session')!.value}`;
  await database.db.update(memberships).set({ ccOnInterviews: true }).where(eq(memberships.userId, ownerId));
  const [rec] = await database.db.insert(users).values({ email: 'meera@example.com', name: 'Meera Krishnan', passwordHash: 'x' }).returning();
  recruiterId = rec!.id;
  await database.db.insert(memberships).values({ orgId, userId: recruiterId, role: 'recruiter', phone: '+91 98400 11111' });
  const [pos] = await database.db
    .insert(positions)
    .values({ orgId, title: 'Graphic Designer', status: 'open', ownerUserId: recruiterId, matchKeywords: ['designer'], mustHaves: 'a portfolio link' })
    .returning();
  positionId = pos!.id;
  await database.db.insert(inboxConnections).values({ orgId, email: 'hr@example.com', refreshTokenEnc: 'unused-with-fakes', searchQuery: DEFAULT_GMAIL_QUERY, earliestDate: testYmd(-6), status: 'active' });
  await setSettings('automation', { emailsEnabled: true, leadEmails: { enabled: true, digestOver: 3 } });
  world.ai.respond = (user) => (user.includes('Priya') ? PRIYA : { is_application: false, fit_score: '' });
});

afterAll(async () => {
  await worker?.stop();
  await app?.close();
  await database?.close();
});

describe('candidate journey', () => {
  let appId = '';
  let token = '';

  it('reads the inbox: scores the application, skips the rest, never twice', async () => {
    world.inbox.add({ id: 'm1', from: 'Priya Raman <priya@example.com>', subject: 'Application for Graphic Designer', date: new Date(now.getTime() - 3600_000), text: 'Hello, please find my CV attached. Priya', attachments: [{ filename: 'Priya CV.txt', mimeType: 'text/plain', data: Buffer.from('Priya Raman, designer, 3 years at a branding studio.') }] });
    world.inbox.add({ id: 'm2', from: 'sales@seo.example', subject: 'Rank #1 on Google', date: new Date(now.getTime() - 1800_000), text: 'We offer SEO services.', attachments: [] });
    const r = await runIntake(deps, orgId);
    expect(r).toMatchObject({ added: 1, skipped: 1 });
    expect((await runIntake(deps, orgId)).added).toBe(0);
    const [a] = await database.db.select().from(applications).where(eq(applications.orgId, orgId));
    appId = a!.id;
    expect(a).toMatchObject({ stage: 'ai_scored', positionId, ownerUserId: recruiterId, source: 'email' });
    const detail = (await app.inject({ method: 'GET', url: `/v1/applications/${appId}`, headers: { cookie: ownerCookie } })).json();
    expect(detail.evaluations[0]).toMatchObject({ score: 8, recommendation: 'proceed' });
    expect(detail.documents[0].filename).toBe('Priya CV.txt');
  });

  it('tells the recruiter about the new lead', async () => {
    await drain();
    advance(3);
    await drain();
    const lead = world.mailer.to('meera@example.com');
    expect(lead).toHaveLength(1);
    expect(lead[0]!.subject).toContain('Priya Raman');
  });

  it('shortlisting sends the Tara link and moves the stage', async () => {
    await moveStage(database.db, sys(), appId, 'shortlisted', 'Good portfolio');
    await drain();
    const mail = world.mailer.to(PRIYA.email);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.fromEmail).toBe('hr@example.com');
    token = tokenFrom(mail[0]!.text);
    expect(token).not.toBe('');
    expect(await stageOf(appId)).toBe('screening_sent');
    const p = await page(token);
    expect(p).toMatchObject({ valid: true, phase: 'talk', first: 'Priya', role: 'Graphic Designer', company: { name: 'EyeLevel Growth Studio', tz: 'IST' } });
    expect(p.consentText).toContain("EyeLevel Growth Studio's hiring team");
  });

  it('a wrong token shows nothing', async () => {
    expect(await page('x'.repeat(24))).toEqual({ valid: false });
  });

  it('when ElevenLabs refuses the call link, the candidate gets a plain message (not a server error)', async () => {
    world.voice.signedUrlError = 'ElevenLabs 404 {"detail":{"status":"agent_not_found"}}';
    try {
      const r = await post(`/v1/c/${token}/screening/start`, { consent: true });
      expect(r).toMatchObject({ ok: false, msg: expect.stringContaining('Tara is not available right now') });
    } finally {
      world.voice.signedUrlError = null;
    }
  });

  it('a call the browser could not open is reported to the server log', async () => {
    expect(await post(`/v1/c/${token}/screening/error`, { message: 'Missing required dynamic variables', ua: 'test' })).toEqual({ ok: true });
    expect((await app.inject({ method: 'POST', url: `/v1/c/${'x'.repeat(24)}/screening/error`, payload: { message: 'x' } })).statusCode).toBe(404);
  });

  it('the conversation with Tara: consent, start, result', async () => {
    expect((await post(`/v1/c/${token}/screening/start`, { consent: false })).ok).toBe(false);
    const start = await post(`/v1/c/${token}/screening/start`, { consent: true });
    expect(start).toMatchObject({ ok: true, signedUrl: 'wss://example.test/signed', vars: { first_name: 'Priya', role: 'Graphic Designer', role_brief: 'Must have: a portfolio link' } });
    world.voice.conversations.set('conv_priya_0001', {
      id: 'conv_priya_0001',
      agentId: 'agent-test',
      status: 'processing',
      clientData: { dynamic_variables: { booking_code: start.vars.booking_code } },
      transcript: [],
      dataCollection: {},
      summary: '',
    });
    expect(await post(`/v1/c/${token}/screening/finish`, { conversationId: 'conv_priya_0001', attempt: 0 })).toEqual({ ok: true, done: false });
    // the call stays "processing": the page lets them book meanwhile
    expect((await page(token)).phase).toBe('book');
    world.voice.conversations.set('conv_priya_0001', {
      ...world.voice.conversations.get('conv_priya_0001')!,
      status: 'done',
      transcript: [
        { role: 'agent', message: 'Hi Priya', at: 0 },
        { role: 'user', message: 'Hi', at: 3 },
        { role: 'agent', message: '', at: 5 }, // a tool call: no words, not kept
        { role: 'user', message: 'Chennai, yes', at: 21 },
        { role: 'user', message: 'Six lakhs', at: 64 },
      ],
      dataCollection: { interested: true, office_ok: true, current_location: 'Chennai', expected_ctc: '6 LPA', candidate_status: 'working' },
      summary: 'Keen, local, available in 30 days.',
      durationSecs: 252,
    });
    world.voice.audio.set('conv_priya_0001', Buffer.from('ID3-fake-mp3-bytes-0123456789'));
    expect(await post(`/v1/c/${token}/screening/finish`, { conversationId: 'conv_priya_0001', attempt: 1 })).toMatchObject({ done: true, completed: true, interested: true });
    expect(await stageOf(appId)).toBe('screening_done');
    const [s] = await database.db.select().from(screeningSessions).where(eq(screeningSessions.applicationId, appId));
    expect(s).toMatchObject({ status: 'completed', candidateTurns: 3, durationSecs: 252 });
    expect(s!.transcript).toEqual([
      { role: 'agent', message: 'Hi Priya', at: 0 },
      { role: 'user', message: 'Hi', at: 3 },
      { role: 'user', message: 'Chennai, yes', at: 21 },
      { role: 'user', message: 'Six lakhs', at: 64 },
    ]);
  });

  it('HR can read the full transcript and play the recording', async () => {
    const [s] = await database.db.select().from(screeningSessions).where(eq(screeningSessions.applicationId, appId));
    const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers: { cookie: ownerCookie, ...headers } });
    const t = (await get(`/v1/screenings/${s!.id}/transcript`)).json();
    expect(t.durationSecs).toBe(252);
    expect(t.transcript).toHaveLength(4);
    const audio = await get(`/v1/screenings/${s!.id}/audio`);
    expect(audio.statusCode).toBe(200);
    expect(audio.headers['content-type']).toBe('audio/mpeg');
    expect(audio.rawPayload.toString()).toBe('ID3-fake-mp3-bytes-0123456789');
    const part = await get(`/v1/screenings/${s!.id}/audio`, { range: 'bytes=4-7' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 4-7/29');
    expect(part.rawPayload.toString()).toBe('fake');
    // older calls (saved before transcripts were kept) are read from ElevenLabs once, then kept
    await database.db.update(screeningSessions).set({ transcript: [] }).where(eq(screeningSessions.id, s!.id));
    expect((await get(`/v1/screenings/${s!.id}/transcript`)).json().transcript).toHaveLength(4);
    // not signed in: nothing
    expect((await app.inject({ method: 'GET', url: `/v1/screenings/${s!.id}/audio` })).statusCode).toBe(401);
    expect((await get('/v1/screenings/00000000-0000-4000-8000-000000000000/transcript')).statusCode).toBe(404);
  });

  it('sends the booking invitation half an hour after the talk', async () => {
    await drain();
    expect(world.mailer.to(PRIYA.email)).toHaveLength(1);
    advance(31);
    await drain();
    const mail = world.mailer.to(PRIYA.email);
    expect(mail).toHaveLength(2);
    expect(mail[1]!.subject.toLowerCase()).toContain('interview');
  });

  let firstKey = '';
  let secondKey = '';
  it('books a slot: confirmation, calendar invite, interviewer email', async () => {
    const p = await page(token);
    expect(p.phase).toBe('book');
    firstKey = p.slots.find((s: { key: string }) => s.key.startsWith(testYmd(0)))!.key;
    secondKey = p.slots.find((s: { key: string }) => s.key.startsWith(testYmd(1)))!.key;
    expect((await post(`/v1/c/${token}/book`, { key: firstKey, name: 'Priya Raman', email: 'priya@example.com', phone: '12345' })).ok).toBe(false);
    const r = await post(`/v1/c/${token}/book`, { key: firstKey, name: 'Priya Raman', email: 'priya@example.com', phone: '98765 43210' });
    expect(r.ok).toBe(true);
    expect(await stageOf(appId)).toBe('interview_booked');
    await drain();
    const mine = world.mailer.to(PRIYA.email);
    expect(mine).toHaveLength(3);
    expect(world.calendar.guests(firstKey).sort()).toEqual(['meera@example.com', 'priya@example.com']);
    const iv = world.mailer.to('meera@example.com').filter((m) => m.subject.includes('Priya') && m !== world.mailer.to('meera@example.com')[0]);
    expect(iv).toHaveLength(1);
    expect(iv[0]!.cc).toContain('owner@example.com');
    expect(iv[0]!.html).toContain('8 / 10');
  });

  it('never sends the same email twice, even if the task runs again', async () => {
    const before = world.mailer.sent.length;
    const [b] = await database.db.select().from(tasks).where(and(eq(tasks.name, 'booking.confirmed'), eq(tasks.status, 'done')));
    await queue.enqueue(database.db, { name: 'booking.confirmed', orgId, payload: b!.payload as Record<string, unknown>, runAt: now, dedupeKey: 'replay' });
    await drain();
    expect(world.mailer.sent.length).toBe(before);
  });

  it('moving to another day swaps the calendar guests and confirms again', async () => {
    const r = await post(`/v1/c/${token}/book`, { key: secondKey, name: 'Priya Raman', email: 'priya@example.com', phone: '9876543210' });
    expect(r.ok).toBe(true);
    await drain();
    expect(world.calendar.guests(firstKey)).toEqual([]);
    expect(world.calendar.guests(secondKey).sort()).toEqual(['meera@example.com', 'priya@example.com']);
    expect(world.mailer.to(PRIYA.email)).toHaveLength(4);
    expect((await page(token)).current).toBe(secondKey);
  });

  it('the morning of the interview: reminder to the candidate, the day schedule to the interviewer', async () => {
    now = testAt(1, '01:31'); // 07:01 in Chennai
    await scheduleRecurring(deps);
    await drain();
    const dayOf = world.mailer.to(PRIYA.email);
    expect(dayOf).toHaveLength(5);
    const schedule = world.mailer.to('meera@example.com').at(-1)!;
    expect(schedule.html).toContain('Priya Raman');
  });

  it('interview done: the booking is marked completed', async () => {
    await moveStage(database.db, sys(), appId, 'interviewed', '');
    await drain();
    const detail = (await app.inject({ method: 'GET', url: `/v1/applications/${appId}`, headers: { cookie: ownerCookie } })).json();
    expect(detail.bookings.find((b: { slotKey: string }) => b.slotKey === secondKey).status).toBe('completed');
    expect(detail.bookings.find((b: { slotKey: string }) => b.slotKey === firstKey).status).toBe('cancelled');
  });
});

describe('rules and switches', () => {
  async function newApp(name: string, email: string) {
    const id = await createApplication(database.db, sys(), { name, email, phone: null, roleApplied: 'Graphic Designer', positionId, source: 'manual' });
    await drain();
    return id;
  }

  it('reminders go out, then the link expires', async () => {
    now = testAt(7, '05:00');
    const id = await newApp('Arun Kumar', 'arun@example.com');
    await moveStage(database.db, sys(), id, 'shortlisted', '');
    await drain();
    expect(world.mailer.to('arun@example.com')).toHaveLength(1);
    advance(24 * 60 + 5);
    await drain();
    expect(world.mailer.to('arun@example.com')).toHaveLength(2);
    advance(24 * 60 + 5);
    await drain();
    expect(world.mailer.to('arun@example.com')).toHaveLength(3);
    advance(6 * 24 * 60);
    await drain();
    expect(await stageOf(id)).toBe('expired');
    expect(world.mailer.to('arun@example.com')).toHaveLength(3);
  });

  it('with emails switched off nothing is sent and the candidate is not moved on', async () => {
    await setSettings('automation', { emailsEnabled: false });
    const id = await newApp('Divya S', 'divya@example.com');
    await moveStage(database.db, sys(), id, 'shortlisted', '');
    await drain();
    expect(world.mailer.to('divya@example.com')).toHaveLength(0);
    expect(await stageOf(id)).toBe('shortlisted');
    const [m] = await database.db.select().from(messages).where(and(eq(messages.applicationId, id), eq(messages.templateKey, 'screening_link')));
    expect(m!.status).toBe('skipped');
    await setSettings('automation', { emailsEnabled: true });
  });

  it('without screening, shortlisting invites straight to booking; a full slot cannot be taken', async () => {
    await setSettings('screening', { enabled: false });
    await setSettings('scheduling', { seatsPerSlot: 1 });
    const a = await newApp('Karthik R', 'karthik@example.com');
    const b = await newApp('Lakshmi P', 'lakshmi@example.com');
    await moveStage(database.db, sys(), a, 'shortlisted', '');
    await moveStage(database.db, sys(), b, 'shortlisted', '');
    await drain();
    const ta = tokenFrom(world.mailer.to('karthik@example.com')[0]!.text);
    const tb = tokenFrom(world.mailer.to('lakshmi@example.com')[0]!.text);
    const pa = await page(ta);
    expect(pa.phase).toBe('book');
    const key = pa.slots[0].key;
    expect((await post(`/v1/c/${ta}/book`, { key, name: 'Karthik R', email: 'karthik@example.com', phone: '9876500001' })).ok).toBe(true);
    const pb = await page(tb);
    expect(pb.slots.find((s: { key: string }) => s.key === key).left).toBe(0);
    const r = await post(`/v1/c/${tb}/book`, { key, name: 'Lakshmi P', email: 'lakshmi@example.com', phone: '9876500002' });
    expect(r.ok).toBe(false);
    // a no-show moved back by the recruiter frees the seat and takes them off the calendar event
    await drain();
    expect(world.calendar.guests(key)).toContain('karthik@example.com');
    await moveStage(database.db, sys(), a, 'screening_done', 'Did not come');
    await drain();
    expect(world.calendar.guests(key)).not.toContain('karthik@example.com');
    expect((await page(tb)).slots.find((s: { key: string }) => s.key === key).left).toBe(1);
    await setSettings('screening', { enabled: true });
    await setSettings('scheduling', { seatsPerSlot: 10 });
  });

  it('the ElevenLabs webhook needs a valid signature', async () => {
    await saveIntegration(database.db, sys(), deps.config.masterKey, 'elevenlabs', { apiKey: 'el-key-1234567890', agentId: 'agent-test', webhookSecret: 'whsec_test' });
    const id = await newApp('Nisha T', 'nisha@example.com');
    await moveStage(database.db, sys(), id, 'shortlisted', '');
    await drain();
    const t = tokenFrom(world.mailer.to('nisha@example.com')[0]!.text);
    const start = await post(`/v1/c/${t}/screening/start`, { consent: true });
    const body = JSON.stringify({
      type: 'post_call_transcription',
      data: {
        conversation_id: 'conv_nisha_0001',
        agent_id: 'agent-test',
        status: 'done',
        conversation_initiation_client_data: { dynamic_variables: { booking_code: start.vars.booking_code } },
        transcript: [{ role: 'user', message: 'a' }, { role: 'user', message: 'b' }, { role: 'user', message: 'c' }],
        analysis: { data_collection_results: { interested: { value: false } }, transcript_summary: 'Not interested.' },
      },
    });
    const hook = (sig: string) => app.inject({ method: 'POST', url: '/v1/hooks/elevenlabs', headers: { 'content-type': 'application/json', 'elevenlabs-signature': sig }, payload: body });
    expect((await hook('t=1,v0=bad')).statusCode).toBe(401);
    const ts = Math.floor(now.getTime() / 1000);
    const good = `t=${ts},v0=${createHmac('sha256', 'whsec_test').update(`${ts}.${body}`).digest('hex')}`;
    expect((await hook(good)).statusCode).toBe(200);
    expect(await stageOf(id)).toBe('declined');
    expect((await page(t)).phase).toBe('declined');
  });
});
