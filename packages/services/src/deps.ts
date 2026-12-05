// Builds the Deps object from the process environment. Used by the API and the worker, so both see the same
// integrations, storage and keys.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseMasterKey } from '@eyelevel/core';
import type { Db } from '@eyelevel/db';
import { realProviders } from './integrations.ts';
import type { Deps, ProviderFactory, Storage } from './providers.ts';
import { DiskStorage } from './storage.ts';

export interface DepsEnv {
  NODE_ENV?: string;
  APP_URL: string;
  MASTER_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  STORAGE_DIR?: string;
}

const defaultLog: Deps['log'] = (msg, extra) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

/** The key that encrypts stored API keys and Google tokens. Outside production a fixed development key is allowed. */
export function masterKeyFrom(env: DepsEnv, log: Deps['log'] = defaultLog): Buffer {
  if (env.MASTER_KEY) return parseMasterKey(env.MASTER_KEY);
  if (env.NODE_ENV === 'production') throw new Error('MASTER_KEY is required in production');
  if (env.NODE_ENV !== 'test') log('MASTER_KEY is not set: using the development key. Never do this on the server.');
  return createHash('sha256').update('eyelevel-development-key').digest();
}

export function makeDeps(
  db: Db,
  env: DepsEnv,
  over: { providers?: ProviderFactory; storage?: Storage; now?: () => Date; log?: Deps['log'] } = {},
): Deps {
  const log = over.log ?? defaultLog;
  const config = {
    appUrl: env.APP_URL.replace(/\/$/, ''),
    masterKey: masterKeyFrom(env, log),
    google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } : null,
  };
  return {
    db,
    config,
    providers: over.providers ?? realProviders(db, config),
    storage: over.storage ?? new DiskStorage(path.resolve(env.STORAGE_DIR || './.data/files')),
    now: over.now ?? (() => new Date()),
    log,
  };
}
