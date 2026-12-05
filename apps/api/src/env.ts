import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** The repository root: relative paths in .env mean this folder, whichever folder the process was started from. */
const PLATFORM_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'), // behind Apache/nginx; never exposed directly
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().default('pglite://./.data/pg'),
  /** Public address of the admin app; used for the Origin check and for cookies (https => Secure). */
  APP_URL: z.string().url().default('http://localhost:4000'),
  /** Extra origins allowed to call the API with a session (comma separated), e.g. the Next.js dev server. */
  EXTRA_ORIGINS: z.string().default(''),
  SESSION_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  /** 32 bytes base64. Encrypts Google tokens and API keys in the database. Required in production. */
  MASTER_KEY: z.string().optional(),
  /** Run the background worker inside the API process (needed with a pglite:// database, handy in dev). */
  RUN_WORKER: z.enum(['0', '1']).default('0'),
  /** Google OAuth client (Google Cloud console, type "Web application"). Redirect URI: <APP_URL>/v1/integrations/google/callback */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Where CVs are kept. Back it up with the database. */
  STORAGE_DIR: z.string().default('./.data/files'),
  /** The built admin app (apps/admin/dist). Served at /admin when it exists. */
  ADMIN_DIST: z.string().optional(),
  /** Websites whose application form may post to /v1/hooks/apply (comma separated origins). */
  FORM_ORIGINS: z.string().default('https://theeyelevelstudio.com,https://www.theeyelevelstudio.com'),
  /** Lets a server (e.g. n8n) post to /v1/hooks/apply without a browser Origin: it sends this in X-Form-Secret. Empty = not allowed. */
  FORM_SECRET: z.string().default(''),
  /** Which company the website form's applications belong to. */
  FORM_ORG_SLUG: z.string().default('eyelevel'),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const env = schema.parse(source);
  const pg = /^pglite:\/\/(.+)$/.exec(env.DATABASE_URL);
  if (pg && pg[1] !== 'memory' && !path.isAbsolute(pg[1]!)) env.DATABASE_URL = `pglite://${path.resolve(PLATFORM_ROOT, pg[1]!)}`;
  if (!path.isAbsolute(env.STORAGE_DIR)) env.STORAGE_DIR = path.resolve(PLATFORM_ROOT, env.STORAGE_DIR);
  if (env.NODE_ENV === 'production' && !env.MASTER_KEY) throw new Error('MASTER_KEY is required in production');
  return env;
}
