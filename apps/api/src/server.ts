// Starts the API. Runs database migrations first, so a deploy is: copy the code, restart.
import { mkdirSync } from 'node:fs';
import { openDatabase } from '@eyelevel/db';
import { buildHandlers, everyMinute, startWorker, type RunningWorker } from '@eyelevel/worker';
import { buildApp } from './app.ts';
import { loadEnv } from './env.ts';

const env = loadEnv();
if (env.DATABASE_URL.startsWith('pglite://') && !env.DATABASE_URL.endsWith('memory')) {
  mkdirSync(env.DATABASE_URL.slice('pglite://'.length), { recursive: true });
}
const database = await openDatabase(env.DATABASE_URL, { migrate: true });
const app = await buildApp({ db: database.db, env });

let worker: RunningWorker | undefined;
if (env.RUN_WORKER === '1') worker = startWorker({ db: database.db, handlers: buildHandlers(app.deps), everyMinute: everyMinute(app.deps) });
else if (database.kind === 'pglite') app.log.warn('RUN_WORKER is off and the database is PGlite: background tasks will wait until a worker runs.');

await app.listen({ host: env.HOST, port: env.PORT });

const shutdown = async () => {
  await app.close();
  await worker?.stop();
  await database.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
