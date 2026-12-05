// Connecting Google: the sign-in always asks which account, and switching to another mailbox (e.g. to hr@) makes
// its first read go back to the "read emails from" date instead of only the last week.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { inboxConnections, openDatabase, type Database } from '@eyelevel/db';
import { DEFAULT_GMAIL_QUERY, googleAuthUrl, saveGoogleConnection, systemActor } from '@eyelevel/services';
import { bootstrapOrg } from '../src/services/bootstrap.ts';

const KEY = Buffer.alloc(32, 7);
let database: Database;
let orgId = '';
const conn = async () => (await database.db.select().from(inboxConnections).where(eq(inboxConnections.orgId, orgId)))[0]!;

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
  const r = await bootstrapOrg(database.db, { orgName: 'EyeLevel', orgSlug: 'eyelevel', owner: { email: 'owner@example.com', name: 'Owner', password: 'owner-password-1' } });
  orgId = r.orgId;
  await database.db.insert(inboxConnections).values({
    orgId,
    email: 'akmal@example.com',
    refreshTokenEnc: 'old',
    searchQuery: DEFAULT_GMAIL_QUERY,
    earliestDate: '2026-11-01',
    lastPolledAt: new Date('2026-12-05T10:00:00Z'),
    status: 'active',
  });
});

afterAll(async () => {
  await database.close();
});

describe('Google connection', () => {
  it('asks which Google account to use every time', () => {
    const url = new URL(googleAuthUrl('client', 'https://app.example.com/cb', 'state'));
    expect(url.searchParams.get('prompt')).toBe('select_account consent');
  });

  it('keeps the read position when the same mailbox reconnects', async () => {
    await saveGoogleConnection(database.db, systemActor(orgId), KEY, { email: 'Akmal@example.com', refreshToken: 'token-1' });
    const c = await conn();
    expect(c.lastPolledAt).not.toBeNull();
    expect(c.earliestDate).toBe('2026-11-01');
  });

  it('reads another mailbox from the start date, keeping the search and the date', async () => {
    await saveGoogleConnection(database.db, systemActor(orgId), KEY, { email: 'hr@example.com', refreshToken: 'token-2' });
    const c = await conn();
    expect(c.email).toBe('hr@example.com');
    expect(c.lastPolledAt).toBeNull();
    expect(c.earliestDate).toBe('2026-11-01');
    expect(c.searchQuery).toBe(DEFAULT_GMAIL_QUERY);
  });
});

describe('Tara role brief', () => {
  it('turns the job description into short plain text', async () => {
    const { roleBrief } = await import('@eyelevel/services');
    expect(roleBrief('## About\n**Edit reels** for [clients](https://x.y)\n* Premiere', 'a showreel')).toBe('About\nEdit reels for clients\n- Premiere\nMust have: a showreel');
    expect(roleBrief('', '')).toMatch(/No further details/);
    expect(roleBrief('word '.repeat(600), '').length).toBeLessThanOrEqual(1504);
  });
});
