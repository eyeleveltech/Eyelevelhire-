// The background job queue, on Postgres. Replaces the old "scan every Sheet row every 10 minutes" loop:
// a change adds a task (in the same transaction), and the worker runs it when it is due.
import { and, asc, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from './client.ts';
import { tasks } from './schema.ts';

export type TaskRow = typeof tasks.$inferSelect;

export interface EnqueueInput {
  name: string;
  orgId?: string | null;
  payload?: Record<string, unknown>;
  runAt?: Date;
  maxAttempts?: number;
  /** Same key twice = one task. Use for "reminder_1:<application id>" and the like. */
  dedupeKey?: string;
}

/** Adds a task. Returns null when a task with the same dedupeKey already exists. */
export async function enqueue(db: DbOrTx, t: EnqueueInput): Promise<TaskRow | null> {
  const rows = await db
    .insert(tasks)
    .values({
      name: t.name,
      orgId: t.orgId ?? null,
      payload: t.payload ?? {},
      runAt: t.runAt ?? new Date(),
      maxAttempts: t.maxAttempts ?? 3,
      dedupeKey: t.dedupeKey ?? null,
    })
    .onConflictDoNothing({ target: tasks.dedupeKey })
    .returning();
  return rows[0] ?? null;
}

/**
 * Takes up to `limit` due tasks and marks them running. SKIP LOCKED lets several workers share the queue
 * without taking the same task.
 */
export async function claimDue(db: DbOrTx, workerId: string, limit = 5, now = new Date()): Promise<TaskRow[]> {
  const due = db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.status, 'queued'), lte(tasks.runAt, now)))
    .orderBy(asc(tasks.runAt))
    .limit(limit)
    .for('update', { skipLocked: true });
  return db
    .update(tasks)
    .set({ status: 'running', lockedAt: now, lockedBy: workerId, attempts: sql`${tasks.attempts} + 1` })
    .where(inArray(tasks.id, due))
    .returning();
}

export async function complete(db: DbOrTx, id: string): Promise<void> {
  await db.update(tasks).set({ status: 'done', finishedAt: new Date(), lockedAt: null, lastError: null }).where(eq(tasks.id, id));
}

/** Retry after 1, 5, 25 ... minutes; after the last attempt the task is marked failed and shown on the dashboard. */
export function retryDelayMs(attempt: number): number {
  return 60_000 * 5 ** Math.max(0, attempt - 1);
}

export async function fail(db: DbOrTx, task: Pick<TaskRow, 'id' | 'attempts' | 'maxAttempts'>, error: unknown, now = new Date()): Promise<'retry' | 'failed'> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
  const giveUp = task.attempts >= task.maxAttempts;
  await db
    .update(tasks)
    .set(
      giveUp
        ? { status: 'failed', lastError: message, finishedAt: now, lockedAt: null }
        : { status: 'queued', lastError: message, lockedAt: null, runAt: new Date(now.getTime() + retryDelayMs(task.attempts)) },
    )
    .where(eq(tasks.id, task.id));
  return giveUp ? 'failed' : 'retry';
}

/** A task stuck "running" (the worker died mid-way) goes back to the queue. */
export async function requeueStuck(db: DbOrTx, olderThanMs = 10 * 60_000, now = new Date()): Promise<number> {
  const rows = await db
    .update(tasks)
    .set({ status: 'queued', lockedAt: null, lockedBy: null })
    .where(and(eq(tasks.status, 'running'), lt(tasks.lockedAt, new Date(now.getTime() - olderThanMs))))
    .returning({ id: tasks.id });
  return rows.length;
}

export async function cancelByDedupeKey(db: DbOrTx, dedupeKey: string): Promise<void> {
  await db.update(tasks).set({ status: 'cancelled', finishedAt: new Date() }).where(and(eq(tasks.dedupeKey, dedupeKey), eq(tasks.status, 'queued')));
}
