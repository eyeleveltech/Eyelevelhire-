// One database handle for the whole app.
//   DATABASE_URL=postgres://user:pass@host:5432/db   -> a real Postgres server (production, the VPS)
//   DATABASE_URL=pglite://./.data/pg                 -> Postgres running inside Node, stored in a folder (local dev)
//   DATABASE_URL=pglite://memory                     -> in memory, gone on exit (tests)
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema.ts';

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
/** A database handle or an open transaction: both run the same queries. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

export interface Database {
  db: Db;
  kind: 'pglite' | 'postgres';
  close(): Promise<void>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR || path.join(here, '..', 'migrations');

export async function openDatabase(url: string, opts: { migrate?: boolean } = {}): Promise<Database> {
  let database: Database;
  if (url.startsWith('pglite://')) {
    const where = url.slice('pglite://'.length);
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const client = where === 'memory' || where === '' ? new PGlite() : new PGlite(where);
    const db = drizzle({ client, schema }) as unknown as Db;
    database = { db, kind: 'pglite', close: () => client.close() };
  } else if (/^postgres(ql)?:\/\//.test(url)) {
    const pg = await import('pg');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const pool = new pg.default.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX) || 10 });
    const db = drizzle({ client: pool, schema }) as unknown as Db;
    database = { db, kind: 'postgres', close: () => pool.end() };
  } else {
    throw new Error('DATABASE_URL must start with postgres:// or pglite://');
  }
  if (opts.migrate) await migrate(database);
  return database;
}

export async function migrate(database: Database): Promise<void> {
  if (database.kind === 'pglite') {
    const { migrate: run } = await import('drizzle-orm/pglite/migrator');
    await run(database.db as never, { migrationsFolder: MIGRATIONS_DIR });
  } else {
    const { migrate: run } = await import('drizzle-orm/node-postgres/migrator');
    await run(database.db as never, { migrationsFolder: MIGRATIONS_DIR });
  }
}
