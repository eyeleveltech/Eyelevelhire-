// First-time setup of the new database.
//   pnpm seed --owner-email akmal@example.com --owner-name "Akmal Billekar" [--password ...] [--roles scripts/roles.txt]
// Without --password a strong one is generated and printed once. Safe to run again (nothing is duplicated).
// Uses DATABASE_URL (default pglite://./.data/pg).
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '@eyelevel/db';
import { bootstrapOrg, importRoles, parseRolesTxt } from '../apps/api/src/services/bootstrap.ts';
import { temporaryPassword, MIN_PASSWORD_LENGTH } from '../apps/api/src/auth/password.ts';

const args = process.argv.slice(2);
const opt = (name: string, def = '') => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1]! : def;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const ownerEmail = opt('--owner-email');
const ownerName = opt('--owner-name');
if (!ownerEmail || !ownerName) {
  console.error('Usage: pnpm seed --owner-email you@example.com --owner-name "Your Name" [--password ...] [--roles scripts/roles.txt]');
  process.exit(1);
}
let password = opt('--password');
const generated = !password;
if (generated) password = temporaryPassword();
if (password.length < MIN_PASSWORD_LENGTH) {
  console.error(`The password must have at least ${MIN_PASSWORD_LENGTH} characters.`);
  process.exit(1);
}

const url = process.env.DATABASE_URL || 'pglite://./.data/pg';
if (url.startsWith('pglite://') && !url.endsWith('memory')) mkdirSync(url.slice('pglite://'.length), { recursive: true });
const database = await openDatabase(url, { migrate: true });

const r = await bootstrapOrg(database.db, {
  orgName: opt('--org-name', 'EyeLevel Growth Studio'),
  orgSlug: opt('--org-slug', 'eyelevel'),
  owner: { email: ownerEmail, name: ownerName, password },
});
console.log(r.created ? 'Company created.' : 'Company already there.');

const rolesFile = path.resolve(opt('--roles', path.join(here, 'roles.txt')));
if (existsSync(rolesFile)) {
  const roles = parseRolesTxt(readFileSync(rolesFile, 'utf8'));
  const res = await importRoles(database.db, r.orgId, roles);
  console.log(`Jobs from ${path.basename(rolesFile)}: ${res.added} added, ${res.skipped} already there.`);
} else {
  console.log(`No roles file at ${rolesFile}; skipped importing jobs.`);
}

if (generated) console.log(`\nOwner login: ${ownerEmail}\nPassword (shown once, change it after logging in): ${password}\n`);
await database.close();
