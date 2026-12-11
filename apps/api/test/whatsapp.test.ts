// WhatsApp copies of the emails (Meta Cloud API, faked here): who gets which template, that a WhatsApp failure never
// blocks the email or the stage move, the switches, phone numbers, and the Integrations endpoints.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { waBring, waParam, waPhone } from '@eyelevel/core';
import { applications, memberships, messages, openDatabase, positions, users, type Database } from '@eyelevel/db';
import { MemoryStorage, createApplication, fakeProviders, fakeWorld, getSection, makeDeps, moveStage, putSection, rolesLine, sendWhatsApp, type Deps, type FakeWorld } from '@eyelevel/services';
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
let recruiterId: string;
let positionId: string;
let cookie = '';
// a weekday, 11:00 in Chennai: inside the sending window (see clock.ts)
let now = testAt(0, '05:30');
const advance = (minutes: number) => {
  now = new Date(now.getTime() + minutes * 60_000);
};
const drain = () => worker.drain(now);
const sys = () => ({ orgId, userId: ownerId });
const stageOf = async (id: string) => (await database.db.select({ s: applications.stage }).from(applications).where(eq(applications.id, id)))[0]!.s;
const waRows = (applicationId: string) => database.db.select().from(messages).where(and(eq(messages.applicationId, applicationId), eq(messages.channel, 'whatsapp')));

async function setAutomation(patch: Record<string, unknown>) {
  const current = await getSection(database.db, orgId, 'automation');
  await putSection(database.db, sys(), 'automation', { ...current, ...patch });
}

let n = 0;
async function shortlisted(contact: { email?: string | null; phone?: string | null }) {
  n++;
  const id = await createApplication(database.db, sys(), { name: `Priya Raman ${n}`, email: contact.email ?? null, phone: contact.phone ?? null, roleApplied: 'Graphic Designer', positionId, source: 'manual' });
  await drain();
  await moveStage(database.db, sys(), id, 'shortlisted');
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
  const [rec] = await database.db.insert(users).values({ email: 'thanujaa@example.com', name: 'Thanujaa S', passwordHash: 'x' }).returning();
  recruiterId = rec!.id;
  await database.db.insert(memberships).values({ orgId, userId: recruiterId, role: 'recruiter', phone: '98400 11111' });
  const [pos] = await database.db.insert(positions).values({ orgId, title: 'Graphic Designer', status: 'open', ownerUserId: recruiterId, matchKeywords: ['designer'] }).returning();
  positionId = pos!.id;
  const ai = await getSection(database.db, orgId, 'ai');
  await putSection(database.db, sys(), 'ai', { ...ai, autoScore: false });
});

beforeEach(async () => {
  await setAutomation({ emailsEnabled: true, whatsapp: { screeningLink: true, reminders: true, booking: true, team: true } });
});

afterAll(async () => {
  await worker?.stop();
  await app?.close();
  await database?.close();
});

describe('phone numbers and values for WhatsApp', () => {
  it('turns Indian numbers into country code + number, and refuses what cannot be a mobile', () => {
    expect(waPhone('9876543210')).toBe('919876543210');
    expect(waPhone('098765 43210')).toBe('919876543210');
    expect(waPhone('+91 98765-43210')).toBe('919876543210');
    expect(waPhone('919876543210')).toBe('919876543210');
    expect(waPhone('0091 98765 43210')).toBe('919876543210');
    expect(waPhone('+44 7700 900123')).toBe('447700900123');
    expect(waPhone('044 2345 6789')).toBeNull(); // a landline
    expect(waPhone('12345')).toBeNull();
    expect(waPhone('')).toBeNull();
    expect(waPhone(null)).toBeNull();
  });

  it('cleans values the way Meta requires', () => {
    expect(waParam('line one\nline two\t end')).toBe('line one line two end');
    expect(waParam('a      b')).toBe('a b');
    expect(waParam('')).toBe('-');
    expect(waParam(undefined)).toBe('-');
    expect(waParam(5)).toBe('5');
  });

  it('asks for the laptop only when the job says so', () => {
    expect(waBring(true)).toMatch(/^your laptop \(fully charged, for a short practical task after the interview\), your CV/);
    expect(waBring(false)).toBe('your CV and samples of your work');
  });
});

describe('Tara link on WhatsApp', () => {
  it('goes with the shortlist email, to the candidate number, with the filled template', async () => {
    const id = await shortlisted({ email: 'priya1@example.com', phone: '+91 98765 43210' });
    expect(await stageOf(id)).toBe('screening_sent');
    expect(world.mailer.to('priya1@example.com')).toHaveLength(1);
    const sent = world.whatsapp.to('919876543210').filter((m) => m.name === 'el_tara_link');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.language).toBe('en');
    expect(sent[0]!.params.slice(0, 2)).toEqual(['Priya', 'Graphic Designer']);
    expect(sent[0]!.params[2]).toBeTruthy(); // the last day the link works
    // the "Talk to Tara" button gets the candidate's own link code
    const emailLink = /\/c\/([A-Za-z0-9_-]+)/.exec(world.mailer.to('priya1@example.com')[0]!.html)![1]!;
    expect(sent[0]!.button).toBe(emailLink); // the same link as in the email
    const rows = await waRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'sent', templateKey: 'screening_link', toAddress: '919876543210', providerMessageId: expect.stringMatching(/^wamid-/) });
    expect(rows[0]!.subject).toContain('Thank you for applying for the *Graphic Designer* role at EyeLevel Growth Studio');
    expect(rows[0]!.subject).toContain(`[Talk to Tara: ${ORIGIN}/c/${sent[0]!.button}]`);
  });

  it('reaches a candidate with no email address (and the application moves on)', async () => {
    const before = world.whatsapp.sent.length;
    const id = await shortlisted({ phone: '9123456780' });
    expect(await stageOf(id)).toBe('screening_sent');
    expect(world.whatsapp.sent.length).toBe(before + 1);
    expect(world.whatsapp.sent.at(-1)!.to).toBe('919123456780');
  });

  it('a WhatsApp failure is logged but does not stop the email or the stage move', async () => {
    world.whatsapp.failNext = 1;
    const id = await shortlisted({ email: 'priya3@example.com', phone: '9000000003' });
    expect(await stageOf(id)).toBe('screening_sent');
    expect(world.mailer.to('priya3@example.com')).toHaveLength(1);
    const [row] = await waRows(id);
    expect(row).toMatchObject({ status: 'failed', error: 'fake WhatsApp failure' });
  });

  it('with the master switch off nothing is sent; the WhatsApp message is logged as skipped', async () => {
    await setAutomation({ emailsEnabled: false });
    const before = world.whatsapp.sent.length;
    const id = await shortlisted({ email: 'priya4@example.com', phone: '9000000004' });
    expect(await stageOf(id)).toBe('shortlisted');
    expect(world.whatsapp.sent.length).toBe(before);
    const [row] = await waRows(id);
    expect(row).toMatchObject({ status: 'skipped' });
  });

  it('its own switch turns only WhatsApp off', async () => {
    await setAutomation({ whatsapp: { screeningLink: false, reminders: true, booking: true, team: true } });
    const before = world.whatsapp.sent.length;
    const id = await shortlisted({ email: 'priya5@example.com', phone: '9000000005' });
    expect(await stageOf(id)).toBe('screening_sent');
    expect(world.mailer.to('priya5@example.com')).toHaveLength(1);
    expect(world.whatsapp.sent.length).toBe(before);
    expect(await waRows(id)).toHaveLength(0);
  });

  it('a number WhatsApp cannot use is logged as skipped, and the email still goes', async () => {
    const id = await shortlisted({ email: 'priya6@example.com', phone: '044 2345 6789' });
    expect(await stageOf(id)).toBe('screening_sent');
    const [row] = await waRows(id);
    expect(row).toMatchObject({ status: 'skipped', error: 'Not a valid mobile number for WhatsApp' });
  });

  it('sends the reminder when the candidate has not talked to Tara', async () => {
    const id = await shortlisted({ email: 'priya7@example.com', phone: '9000000007' });
    advance(25 * 60);
    await drain();
    expect(world.whatsapp.to('919000000007').map((m) => m.name)).toEqual(['el_tara_link', 'el_tara_reminder']);
    expect((await waRows(id)).map((r) => r.templateKey).sort()).toEqual(['screening_link', 'screening_reminder']);
  });
});

describe('a template in WhatsApp Manager that is an older version', () => {
  it('still sends, without the newest values, when Meta has fewer {{ }} than the app sends', async () => {
    // no job, so no new-lead alert to a team leader. el_interview_invite created before "Please bring: {{3}}" was added (Meta 132000: 3 sent, 2 expected)
    world.whatsapp.approvedParams.set('el_interview_invite', 2);
    try {
      const id = await createApplication(database.db, sys(), { name: 'Anu Joseph', email: 'anu@example.com', phone: '98765 40001', roleApplied: '', positionId: null, source: 'manual' });
      const r = await sendWhatsApp(deps, { orgId, applicationId: id, key: 'interview_invite', idempotencyKey: 'old-template-test', to: '98765 40001', group: 'booking', params: ['Anu', 'Graphic Designer', 'your CV and samples of your work'], button: 'abc123' });
      expect(r).toBe('sent');
      expect(world.whatsapp.to('919876540001').at(-1)).toMatchObject({ name: 'el_interview_invite', params: ['Anu', 'Graphic Designer'], button: 'abc123' });
      const [row] = await waRows(id);
      expect(row).toMatchObject({ status: 'sent', error: null });
      expect(row!.subject).not.toContain('samples of your work'); // the log shows what the candidate actually got
    } finally {
      world.whatsapp.approvedParams.clear();
    }
  });

  it('a template with more values than the app sends still fails, with the reason', async () => {
    world.whatsapp.approvedParams.set('el_interview_invite', 4);
    try {
      const id = await createApplication(database.db, sys(), { name: 'Anu Varghese', email: 'anu.v@example.com', phone: '98765 40002', roleApplied: '', positionId: null, source: 'manual' });
      const r = await sendWhatsApp(deps, { orgId, applicationId: id, key: 'interview_invite', idempotencyKey: 'old-template-test-2', to: '98765 40002', group: 'booking', params: ['Anu', 'Graphic Designer', 'your CV'], button: 'abc123' });
      expect(r).toBe('failed');
      const [row] = await waRows(id);
      expect(row!.error).toContain('expected number of params (4)');
    } finally {
      world.whatsapp.approvedParams.clear();
    }
  });
});

describe('team alerts on WhatsApp', () => {
  it('lists the roles in a summary in one short line', () => {
    expect(rolesLine(['Video Editor', 'Video Editor ', 'Social Media Intern'])).toBe('Video Editor, Social Media Intern');
    expect(rolesLine(['A', 'B', 'C', 'D', 'E', 'A'])).toBe('A, B, C and 2 more');
    expect(rolesLine(['', '  '])).toBe('Not given');
  });


  it('tells the job owner about a new lead on their number from the Team page', async () => {
    await setAutomation({ leadEmails: { enabled: true, digestOver: 3 } });
    const ai = await getSection(database.db, orgId, 'ai');
    await putSection(database.db, sys(), 'ai', { ...ai, autoScore: true });
    world.ai.respond = () => ({ is_application: true, fit_score: 8, must_haves_met: true, why: 'Strong portfolio.', strengths: 'Branding', gaps: 'Motion', name: 'Kavya Nair' });
    const id = await createApplication(database.db, sys(), { name: 'Kavya Nair', email: 'kavya@example.com', phone: '9000000010', roleApplied: 'Graphic Designer', positionId, source: 'manual' });
    await database.db.update(applications).set({ createdAt: now }).where(eq(applications.id, id)); // the test clock, not the real one
    await drain();
    expect(await stageOf(id)).toBe('ai_scored');
    advance(3);
    await drain();
    const lead = world.whatsapp.to('919840011111').filter((m) => m.name === 'el_team_new_candidate');
    expect(lead).toHaveLength(1);
    expect(lead[0]!.params).toEqual(['Thanujaa', 'Kavya Nair', 'Graphic Designer', '8/10']);
    expect(lead[0]!.button).toBe(id); // "Review candidate" opens /admin/candidates/<id>
    await putSection(database.db, sys(), 'ai', { ...ai, autoScore: false });
  });
});

describe('Settings > Integrations: WhatsApp', () => {
  const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/v1${url}`, headers: { origin: ORIGIN, cookie }, payload: payload as never });

  it('saves the account without ever sending the token back, and lists the templates to create', async () => {
    expect((await call('PUT', '/integrations/whatsapp', { phoneNumberId: 'not-a-number', accessToken: 'EAAG' + 'x'.repeat(40) })).statusCode).toBe(400);
    const ok = await call('PUT', '/integrations/whatsapp', { phoneNumberId: '123456789012345', accessToken: 'EAAG' + 'x'.repeat(40), language: 'en' });
    expect(ok.statusCode).toBe(200);
    // the token may be left out to keep the saved one
    expect((await call('PUT', '/integrations/whatsapp', { phoneNumberId: '123456789012345', language: 'en_US' })).statusCode).toBe(200);
    const g = (await call('GET', '/integrations')).json();
    expect(g.whatsapp).toMatchObject({ connected: true, phoneNumberId: '123456789012345', language: 'en_US', tokenHint: 'EAAGxx...xxxx' });
    expect(JSON.stringify(g)).not.toContain('x'.repeat(20));
    const tara = g.whatsapp.templates.find((t: { name: string }) => t.name === 'el_tara_link');
    expect(tara.body).toContain('at EyeLevel Growth Studio.');
    expect(tara.body).not.toContain('[company]');
    expect(tara.footer).toBe('EyeLevel Growth Studio · Hiring team');
    expect(tara.button).toEqual({ text: 'Talk to Tara', url: `${ORIGIN}/c/{{1}}`, dynamic: true, example: `${ORIGIN}/c/k3Jd8sLq0aZx` });
    const digest = g.whatsapp.templates.find((t: { name: string }) => t.name === 'el_team_pending_reviews');
    expect(digest.button).toMatchObject({ dynamic: false, url: `${ORIGIN}/admin/candidates?owner=me&stage=ai_scored` });
  });

  it('tests the connection and sends a test message', async () => {
    expect((await call('POST', '/integrations/whatsapp/test')).json()).toMatchObject({ ok: true, message: expect.stringContaining('Test Business') });
    const r = (await call('POST', '/integrations/whatsapp/send-test', { to: '98765 43210' })).json();
    expect(r).toMatchObject({ ok: true });
    expect(world.whatsapp.sent.at(-1)).toMatchObject({ to: '919876543210', name: 'hello_world', language: 'en_US', params: [] });
    const t = (await call('POST', '/integrations/whatsapp/send-test', { to: '98765 43210', template: 'interview_today' })).json();
    expect(t).toMatchObject({ ok: true });
    expect(world.whatsapp.sent.at(-1)).toMatchObject({ name: 'el_interview_today', params: ['Priya', 'Graphic Designer', '11:00 AM IST', expect.any(String), expect.stringContaining('your laptop')] });
    expect(world.whatsapp.sent.at(-1)!.button).toBeUndefined();
    await call('POST', '/integrations/whatsapp/send-test', { to: '98765 43210', template: 'screening_link' });
    expect(world.whatsapp.sent.at(-1)).toMatchObject({ name: 'el_tara_link', button: 'k3Jd8sLq0aZx' });
    expect((await call('POST', '/integrations/whatsapp/send-test', { to: '12345' })).statusCode).toBe(400);
  });

  it('the test message still goes out from an older template, and says what to update', async () => {
    // el_interview_booked approved before "Please bring" was added (Meta 132000: 6 sent, 5 expected)
    world.whatsapp.approvedParams.set('el_interview_booked', 5);
    try {
      const r = (await call('POST', '/integrations/whatsapp/send-test', { to: '98765 43210', template: 'interview_confirmed' })).json();
      expect(r.ok).toBe(true);
      expect(r.message).toContain('it has 5 values and the app now sends 6');
      expect(r.message).toContain('what to bring');
      expect(world.whatsapp.sent.at(-1)).toMatchObject({ name: 'el_interview_booked' });
      expect(world.whatsapp.sent.at(-1)!.params).toHaveLength(5);
    } finally {
      world.whatsapp.approvedParams.clear();
    }
  });
});

describe('Settings > Integrations: ElevenLabs test', () => {
  const call = (url: string) => app.inject({ method: 'POST', url: `/v1${url}`, headers: { origin: ORIGIN, cookie } });

  it('opens a real test call with every variable Tara uses, and reports when ElevenLabs refuses it', async () => {
    const ok = (await call('/integrations/elevenlabs/test')).json();
    expect(ok).toMatchObject({ ok: true, message: expect.stringContaining('accepted a test call') });
    expect(Object.keys(world.voice.testCalls.at(-1)!).sort()).toEqual(['applied_date', 'booking_code', 'candidate_name', 'exp_hint', 'first_name', 'role', 'role_brief', 'role_question']);
    world.voice.callError = 'The AI agent you are trying to reach is not available.';
    try {
      const refused = (await call('/integrations/elevenlabs/test')).json();
      expect(refused).toEqual({ ok: false, message: 'ElevenLabs refused the call: The AI agent you are trying to reach is not available.' });
    } finally {
      world.voice.callError = null;
    }
  });
});
