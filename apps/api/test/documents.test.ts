// CV preview: a CV opens inside the admin instead of downloading. PDFs go to the browser's viewer; Word, text and
// pictures come back under a sandbox where nothing can run; other files are refused; and a CV stays invisible to
// anyone who cannot see the candidate.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { memberships, openDatabase, users, type Database } from '@eyelevel/db';
import { MemoryStorage, createApplication, fakeProviders, fakeWorld, makeDeps } from '@eyelevel/services';
import { buildApp } from '../src/app.ts';
import { hashPassword } from '../src/auth/password.ts';
import { loadEnv } from '../src/env.ts';
import { bootstrapOrg } from '../src/services/bootstrap.ts';
import { testAt } from './clock.ts';

const ORIGIN = 'http://localhost:4000';
const now = testAt(0, '05:30');
let database: Database;
let app: FastifyInstance;
let appId = '';

type Session = Awaited<ReturnType<typeof login>>;
let owner: Session;
let interviewer: Session;

async function login(email: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { origin: ORIGIN }, payload: { email, password } });
  const cookie = `el_session=${r.cookies.find((c) => c.name === 'el_session')!.value}`;
  return {
    get: (url: string) => app.inject({ method: 'GET', url: `/v1${url}`, headers: { origin: ORIGIN, cookie } }),
    upload: (url: string, name: string, data: Buffer) => {
      const b = '----eyelevelDocTest';
      const body = Buffer.concat([
        Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        data,
        Buffer.from(`\r\n--${b}--\r\n`),
      ]);
      return app.inject({ method: 'POST', url: `/v1${url}`, headers: { origin: ORIGIN, cookie, 'content-type': `multipart/form-data; boundary=${b}` }, payload: body });
    },
  };
}

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
  const env = loadEnv({ NODE_ENV: 'test', APP_URL: ORIGIN } as NodeJS.ProcessEnv);
  const deps = makeDeps(database.db, env, { providers: fakeProviders(fakeWorld()), storage: new MemoryStorage(), now: () => now, log: () => {} });
  app = await buildApp({ db: database.db, env, logger: false, deps });
  const r = await bootstrapOrg(database.db, { orgName: 'EyeLevel Growth Studio', orgSlug: 'eyelevel', owner: { email: 'owner@example.com', name: 'Akmal Billekar', password: 'owner-password-1' } });
  const [u] = await database.db.insert(users).values({ email: 'iv@example.com', name: 'Iva N', passwordHash: await hashPassword('interviewer-pass-1') }).returning();
  await database.db.insert(memberships).values({ orgId: r.orgId, userId: u!.id, role: 'interviewer' });
  appId = await createApplication(database.db, { orgId: r.orgId, userId: r.ownerUserId }, { name: 'Kiran Kumar', email: 'kiran@example.com', phone: null, roleApplied: 'Video Editor', positionId: null, source: 'manual' });
  owner = await login('owner@example.com', 'owner-password-1');
  interviewer = await login('iv@example.com', 'interviewer-pass-1');
});

afterAll(async () => {
  await app?.close();
  await database?.close();
});

async function upload(name: string, data: Buffer) {
  const res = await owner.upload(`/applications/${appId}/documents`, name, data);
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: string }).id;
}

describe('CV preview', () => {
  it('shows a PDF inline in the browser viewer, while download still downloads', async () => {
    const id = await upload('Kiran CV.pdf', Buffer.from('%PDF-1.4\nKiran Kumar, video editor.\n%%EOF'));
    const res = await owner.get(`/documents/${id}/preview`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('inline; filename="Kiran CV.pdf"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    // the browser's PDF viewer does not work inside a sandbox, and a PDF cannot run as a page anyway
    expect(res.headers['content-security-policy']).toBeUndefined();
    const dl = await owner.get(`/documents/${id}/download`);
    expect(dl.headers['content-disposition']).toContain('attachment;');
  });

  it('shows a text CV as plain text, sandboxed', async () => {
    const id = await upload('cv.txt', Buffer.from('<script>alert(1)</script> Kiran Kumar'));
    const res = await owner.get(`/documents/${id}/preview`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('turns a Word file into a readable page, sandboxed, and says so when it cannot be read', async () => {
    const id = await upload('Kiran CV.docx', Buffer.from('not really a word file'));
    const res = await owner.get(`/documents/${id}/preview`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.body).toContain('<title>Kiran CV.docx</title>');
    expect(res.body).toContain('could not be read for a preview');
  });

  it('refuses files it cannot show', async () => {
    const id = await upload('old.doc', Buffer.from('binary word 97'));
    const res = await owner.get(`/documents/${id}/preview`);
    expect(res.statusCode).toBe(400);
  });

  it('hides the CV from someone who cannot see the candidate', async () => {
    const id = await upload('again.pdf', Buffer.from('%PDF-1.4\n%%EOF'));
    expect((await interviewer.get(`/documents/${id}/preview`)).statusCode).toBe(404);
    expect((await interviewer.get(`/documents/${id}/download`)).statusCode).toBe(404);
  });
});
