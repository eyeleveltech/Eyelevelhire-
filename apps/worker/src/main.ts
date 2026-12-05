// The worker as its own process (production): `pnpm --filter @eyelevel/worker start`.
// With a pglite:// database run it inside the API instead (RUN_WORKER=1), since PGlite allows one process.
import { openDatabase } from '@eyelevel/db';
import { makeDeps } from '@eyelevel/services';
import { buildHandlers, everyMinute } from './handlers.ts';
import { startWorker } from './runner.ts';

const url = process.env.DATABASE_URL ?? '';
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.error('The standalone worker needs DATABASE_URL=postgres://... For a pglite database, set RUN_WORKER=1 on the API instead.');
  process.exit(1);
}

const database = await openDatabase(url); // the API runs the migrations
const deps = makeDeps(database.db, { ...process.env, APP_URL: process.env.APP_URL ?? 'http://localhost:4000' });
const worker = startWorker({
  db: database.db,
  handlers: buildHandlers(deps),
  everyMinute: everyMinute(deps),
  pollMs: Number(process.env.WORKER_POLL_MS) || 2000,
});

const shutdown = async () => {
  await worker.stop();
  await database.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
