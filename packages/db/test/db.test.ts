import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { STAGES, ROLES } from '@eyelevel/core';
import { openDatabase, organizations, queue, roleEnum, stageEnum, tasks, type Database } from '../src/index.ts';

let database: Database;

beforeAll(async () => {
  database = await openDatabase('pglite://memory', { migrate: true });
});
afterAll(async () => {
  await database?.close();
});

describe('schema', () => {
  it('enum values match @eyelevel/core', () => {
    expect([...stageEnum.enumValues]).toEqual([...STAGES]);
    expect([...roleEnum.enumValues]).toEqual([...ROLES]);
  });
  it('migrations run and tables accept rows', async () => {
    const [org] = await database.db.insert(organizations).values({ name: 'EyeLevel', slug: 'eyelevel' }).returning();
    expect(org!.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('task queue', () => {
  it('runs a task once, even when enqueued twice with the same key', async () => {
    const db = database.db;
    const a = await queue.enqueue(db, { name: 'test.reminder', dedupeKey: 'reminder_1:app-1', payload: { n: 1 } });
    const b = await queue.enqueue(db, { name: 'test.reminder', dedupeKey: 'reminder_1:app-1', payload: { n: 2 } });
    expect(a).not.toBeNull();
    expect(b).toBeNull();
    const claimed = await queue.claimDue(db, 'w1', 10);
    expect(claimed.map((t) => t.id)).toEqual([a!.id]);
    expect(claimed[0]!.attempts).toBe(1);
    expect(await queue.claimDue(db, 'w2', 10)).toHaveLength(0); // already running
    await queue.complete(db, a!.id);
    const [row] = await db.select().from(tasks).where(eq(tasks.id, a!.id));
    expect(row!.status).toBe('done');
  });

  it('waits for run_at', async () => {
    const db = database.db;
    const later = new Date(Date.now() + 3600_000);
    await queue.enqueue(db, { name: 'test.later', runAt: later });
    expect((await queue.claimDue(db, 'w1', 10)).filter((t) => t.name === 'test.later')).toHaveLength(0);
    const due = await queue.claimDue(db, 'w1', 10, new Date(later.getTime() + 1));
    expect(due.map((t) => t.name)).toContain('test.later');
  });

  it('retries with backoff, then marks failed', async () => {
    const db = database.db;
    const t0 = new Date('2026-10-05T00:00:00Z');
    const t = await queue.enqueue(db, { name: 'test.flaky', maxAttempts: 2, runAt: t0 });
    let [c] = await queue.claimDue(db, 'w1', 1, t0);
    expect(await queue.fail(db, c!, new Error('boom'), t0)).toBe('retry');
    let [row] = await db.select().from(tasks).where(eq(tasks.id, t!.id));
    expect(row!.status).toBe('queued');
    expect(row!.runAt.getTime()).toBe(t0.getTime() + 60_000);
    [c] = await queue.claimDue(db, 'w1', 1, new Date(t0.getTime() + 60_000));
    expect(await queue.fail(db, c!, new Error('boom again'), t0)).toBe('failed');
    [row] = await db.select().from(tasks).where(eq(tasks.id, t!.id));
    expect(row!.status).toBe('failed');
    expect(row!.lastError).toBe('boom again');
  });

  it('puts tasks from a dead worker back in the queue', async () => {
    const db = database.db;
    const t0 = new Date('2026-10-06T00:00:00Z');
    await queue.enqueue(db, { name: 'test.stuck', runAt: t0 });
    await queue.claimDue(db, 'w-dead', 1, t0);
    expect(await queue.requeueStuck(db, 10 * 60_000, new Date(t0.getTime() + 11 * 60_000))).toBe(1);
  });
});
