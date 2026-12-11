// Jobs on the website's careers page: switched on per job, given the website's own address (/careers/<slug>) the
// first time and keeping it, served in the website's shape (openPositions + jobListings), and gone when closed.
// The AI reads a pasted job description into the job's fields.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDatabase, type Database } from '@eyelevel/db';
import { MemoryStorage, fakeProviders, fakeWorld, makeDeps, type FakeWorld } from '@eyelevel/services';
import { buildApp } from '../src/app.ts';
import { loadEnv } from '../src/env.ts';
import { bootstrapOrg } from '../src/services/bootstrap.ts';

const ORIGIN = 'http://localhost:4000';
let database: Database;
let app: FastifyInstance;
let world: FakeWorld;
let cookie = '';
const send = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
  app.inject({ method, url: `/v1${url}`, headers: { origin: ORIGIN, cookie }, payload: payload as never });
const publicJobs = async () => (await app.inject({ method: 'GET', url: '/v1/public/jobs', headers: { origin: 'https://theeyelevelstudio.com' } })).json();

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: ORIGIN } as NodeJS.ProcessEnv);
  world = fakeWorld();
  const deps = makeDeps(database.db, env, { providers: fakeProviders(world), storage: new MemoryStorage(), log: () => {} });
  app = await buildApp({ db: database.db, env, logger: false, deps });
  await bootstrapOrg(database.db, { orgName: 'EyeLevel Growth Studio', orgSlug: 'eyelevel', owner: { email: 'owner@example.com', name: 'Akmal Billekar', password: 'owner-password-1' } });
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { origin: ORIGIN }, payload: { email: 'owner@example.com', password: 'owner-password-1' } });
  cookie = `el_session=${login.cookies.find((c) => c.name === 'el_session')!.value}`;
});

afterAll(async () => {
  await app.close();
  await database.close();
});

const post = {
  department: 'Content & AI',
  employmentType: 'Full-time · Internship · On-site',
  location: 'Chennai, India',
  experience: '0–1 years',
  summary: 'Write AI-assisted content for real brands.',
  responsibilities: ['Write blogs and social posts', 'Draft ad copy'],
  requirements: ['Clear written English'],
  qualities: ['Curious'],
  whatYouGet: [],
  benefits: ['Mentorship'],
};

describe('jobs on the website', () => {
  it('only open jobs switched on are listed, in the website shape, with the website address rule', async () => {
    const r = await send('POST', '/positions', { title: 'AI Content & Copywriting Intern', ...post, onWebsite: true });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ slug: 'ai-content-copywriting-intern', publishedAt: expect.any(String) });
    await send('POST', '/positions', { title: 'Hidden Role', ...post }); // not switched on
    await send('POST', '/positions', { title: 'Draft Role', ...post, onWebsite: true, status: 'draft' });

    const res = await app.inject({ method: 'GET', url: '/v1/public/jobs' });
    expect(res.headers['access-control-allow-origin']).toBe('*');
    const j = res.json();
    expect(j.openPositions).toEqual([
      { title: 'AI Content & Copywriting Intern', department: 'Content & AI', type: 'Full-time · Internship · On-site', location: 'Chennai, India', description: 'Write AI-assisted content for real brands.', slug: 'ai-content-copywriting-intern' },
    ]);
    expect(j.jobListings['ai-content-copywriting-intern']).toMatchObject({
      title: 'AI Content & Copywriting Intern',
      type: 'Full-time · Internship · On-site',
      experience: '0–1 years',
      shortDescription: 'Write AI-assisted content for real brands.',
      aboutCompany: expect.stringContaining('EyeLevel'),
      responsibilities: ['Write blogs and social posts', 'Draft ad copy'],
      benefits: ['Mentorship'],
      datePosted: expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/),
    });
    expect(j.jobListings['ai-content-copywriting-intern']).not.toHaveProperty('whatYouGet'); // empty lists are left out, as on the website
  });

  it('keeps the address after a rename, makes clashing addresses unique, and drops closed jobs', async () => {
    const a = (await send('POST', '/positions', { title: 'Video Editor', ...post, onWebsite: true })).json();
    const renamed = (await send('PATCH', `/positions/${a.id}`, { title: 'Senior Video Editor' })).json();
    expect(renamed.slug).toBe('video-editor'); // shared links keep working
    const b = (await send('POST', '/positions', { title: 'Video  Editor!', ...post, onWebsite: true })).json();
    expect(b.slug).toBe('video-editor-2');

    expect(Object.keys((await publicJobs()).jobListings)).toEqual(expect.arrayContaining(['video-editor', 'video-editor-2']));
    await send('PATCH', `/positions/${a.id}`, { status: 'closed' });
    await send('PATCH', `/positions/${b.id}`, { onWebsite: false });
    const after = await publicJobs();
    expect(Object.keys(after.jobListings)).not.toContain('video-editor');
    expect(Object.keys(after.jobListings)).not.toContain('video-editor-2');
  });

  it('switching on later sets the address and date then; switching off and on again keeps them', async () => {
    const c = (await send('POST', '/positions', { title: 'SEO Intern', ...post })).json();
    expect(c.slug).toBeNull();
    const on = (await send('PATCH', `/positions/${c.id}`, { onWebsite: true })).json();
    expect(on.slug).toBe('seo-intern');
    await send('PATCH', `/positions/${c.id}`, { onWebsite: false });
    const again = (await send('PATCH', `/positions/${c.id}`, { onWebsite: true })).json();
    expect(again).toMatchObject({ slug: 'seo-intern', publishedAt: on.publishedAt });
  });

  it('the scoring AI reads the job post lists too', async () => {
    const { openRolesText } = await import('@eyelevel/services');
    const [org] = await database.db.query.organizations.findMany();
    const text = await openRolesText(database.db, org!.id);
    expect(text).toContain('Requirements:\n- Clear written English');
    expect(text).toContain('Experience: 0–1 years');
  });
});

describe('the AI reads a job description', () => {
  it('returns the fields for HR to review, without saving anything', async () => {
    world.ai.respond = () => ({
      title: 'Graphic Designer',
      department: 'Creative Design',
      employmentType: 'Full-time · On-site',
      location: 'Chennai, India',
      experience: '1–2 years',
      summary: 'Design social creatives and brand assets for client brands.',
      responsibilities: ['Design social posts', 'Build brand assets'],
      requirements: ['Figma or Photoshop', 'A portfolio'],
      qualities: ['Eye for detail'],
      whatYouGet: [],
      benefits: [],
      description: 'Designs for client brands. Strong applicants show a portfolio of social creatives.',
      mustHaves: 'a portfolio link',
      matchKeywords: ['Graphic Designer', 'designer', 'x'],
      screeningQuestion: 'Which design of yours are you proudest of, and why?',
    });
    const before = (await send('GET', '/positions')).json().length;
    const r = await send('POST', '/positions/ai-draft', { text: 'We are hiring a graphic designer in Chennai with 1-2 years of experience. Must have a portfolio.' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ title: 'Graphic Designer', mustHaves: 'a portfolio link', matchKeywords: ['graphic designer', 'designer'], requirements: ['Figma or Photoshop', 'A portfolio'] });
    expect(world.ai.calls.at(-1)!.user).toContain('JOB DESCRIPTION:');
    expect((await send('GET', '/positions')).json().length).toBe(before);
  });

  it('a too-short text or an AI out of credit gives a clear message', async () => {
    expect((await send('POST', '/positions/ai-draft', { text: 'designer' })).statusCode).toBe(400);
    world.ai.outOfCredit = true;
    try {
      const r = await send('POST', '/positions/ai-draft', { text: 'We are hiring a graphic designer in Chennai with 1-2 years of experience.' });
      expect(r.statusCode).toBe(400);
      expect(r.json().message).toContain('run out of credit');
    } finally {
      world.ai.outOfCredit = false;
    }
  });
});
