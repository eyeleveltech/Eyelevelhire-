// Runs background tasks from the Postgres queue. Replaces the 10-minute cron loop in vps/server.js.
// Each task has a name; a handler for that name does the work. A throw = retry later (1, 5, 25 min), then failed.
import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { queue, type Db, type queue as Q } from '@eyelevel/db';

export type TaskRow = Q.TaskRow;
export interface TaskContext {
  db: Db;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}
export type Handler = (task: TaskRow, ctx: TaskContext) => Promise<void>;

export interface WorkerOptions {
  db: Db;
  handlers: Record<string, Handler>;
  pollMs?: number;
  batch?: number;
  log?: TaskContext['log'];
  /** Runs at most once a minute before the queue is drained (the recurring-job scheduler). */
  everyMinute?: () => Promise<void>;
}

export interface RunningWorker {
  stop(): Promise<void>;
  /** Runs everything that is due now, once. Used by tests and by the in-process dev mode. */
  drain(now?: Date): Promise<number>;
}

const defaultLog: TaskContext['log'] = (msg, extra) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

export function startWorker(opts: WorkerOptions, { autostart = true } = {}): RunningWorker {
  const id = `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;
  const log = opts.log ?? defaultLog;
  const ctx: TaskContext = { db: opts.db, log };
  const pollMs = opts.pollMs ?? 2000;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let lastStuckCheck = 0;
  let lastMinute = -1;
  let current: Promise<unknown> = Promise.resolve();

  async function runOne(task: TaskRow) {
    const handler = opts.handlers[task.name];
    try {
      if (!handler) throw new Error(`No handler for task "${task.name}"`);
      await handler(task, ctx);
      await queue.complete(opts.db, task.id);
    } catch (err) {
      const outcome = await queue.fail(opts.db, { ...task, maxAttempts: handler ? task.maxAttempts : task.attempts }, err);
      log(outcome === 'failed' ? 'task failed' : 'task will retry', { task: task.name, id: task.id, attempt: task.attempts, error: String((err as Error)?.message ?? err) });
    }
  }

  async function drain(now = new Date()): Promise<number> {
    if (Date.now() - lastStuckCheck > 60_000) {
      lastStuckCheck = Date.now();
      const n = await queue.requeueStuck(opts.db);
      if (n) log('requeued stuck tasks', { count: n });
    }
    const minute = Math.floor(now.getTime() / 60_000);
    if (opts.everyMinute && minute !== lastMinute) {
      lastMinute = minute;
      try {
        await opts.everyMinute();
      } catch (err) {
        log('scheduler failed', { error: String((err as Error)?.message ?? err) });
      }
    }
    let done = 0;
    for (;;) {
      const batch = await queue.claimDue(opts.db, id, opts.batch ?? 5, now);
      if (!batch.length) return done;
      for (const t of batch) await runOne(t); // one at a time: email providers and AI APIs have rate limits
      done += batch.length;
      if (stopped) return done;
    }
  }

  async function tick() {
    if (stopped) return;
    current = drain().catch((err) => log('worker tick failed', { error: String(err?.message ?? err) }));
    await current;
    if (!stopped) timer = setTimeout(tick, pollMs);
  }

  if (autostart) timer = setTimeout(tick, 0);
  log('worker started', { id, handlers: Object.keys(opts.handlers) });

  return {
    drain,
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await current; // let the task in hand finish
    },
  };
}
