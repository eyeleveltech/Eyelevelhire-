// Read-only: why a team member does or does not see each candidate. Changes nothing.
//   pnpm why-hidden --email thanujaa@example.com [--candidate "Priya"]
// Uses DATABASE_URL from .env (the same database the app uses).
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, asc, desc, eq, ilike, inArray, or } from 'drizzle-orm';
import { aiEvaluations, applicationStageHistory, applications, bookings, candidates, memberships, openDatabase, positions, users } from '@eyelevel/db';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? '') : '';
};
const email = opt('--email').trim().toLowerCase();
const search = opt('--candidate').trim();
if (!email) {
  console.error('Usage: pnpm why-hidden --email teamleader@example.com [--candidate "name, email or phone"]');
  process.exit(1);
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
if (!process.env.DATABASE_URL && existsSync(path.join(root, '.env'))) {
  for (const line of readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*DATABASE_URL=(.*)$/);
    if (m) process.env.DATABASE_URL = m[1]!.trim();
  }
}
const database = await openDatabase(process.env.DATABASE_URL || 'pglite://./.data/pg', { migrate: false });
const db = database.db;

try {
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user) throw new Error(`No user with the email ${email}. Check the spelling on the Team page.`);
  const roles = await db.select().from(memberships).where(eq(memberships.userId, user.id));
  if (!roles.length) throw new Error(`${user.name} is not a member of any company.`);
  for (const m of roles) {
    console.log(`\n${user.name} <${user.email}>: role ${m.role}${user.disabledAt ? ' (ACCOUNT DISABLED: cannot sign in)' : ''}`);
    if (m.role === 'owner' || m.role === 'admin' || m.role === 'viewer') {
      console.log('  This role sees every candidate. If a page does not open, it is not a visibility rule: send a screenshot of the error.');
      continue;
    }
    const jobs = await db.select({ id: positions.id, title: positions.title, status: positions.status }).from(positions).where(and(eq(positions.orgId, m.orgId), eq(positions.ownerUserId, user.id)));
    console.log(`  Jobs they own: ${jobs.length ? jobs.map((j) => `${j.title}${j.status === 'open' ? '' : ` (${j.status})`}`).join(', ') : 'none (no job has them as recruiter)'}`);

    // candidates to explain: those assigned to them, for their jobs, booked with them, or matching --candidate
    const booked = await db.select({ id: bookings.applicationId }).from(bookings).where(eq(bookings.interviewerUserId, user.id));
    const bookedIds = new Set(booked.map((b) => b.id));
    const conds = [eq(applications.ownerUserId, user.id)];
    if (jobs.length) conds.push(inArray(applications.positionId, jobs.map((j) => j.id)));
    if (bookedIds.size) conds.push(inArray(applications.id, [...bookedIds]));
    const like = `%${search}%`;
    const rows = await db
      .select({ id: applications.id, stage: applications.stage, ownerUserId: applications.ownerUserId, role: applications.roleApplied, positionId: applications.positionId, receivedAt: applications.receivedAt, name: candidates.name, cEmail: candidates.email, ownerName: users.name })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .leftJoin(users, eq(users.id, applications.ownerUserId))
      .where(and(eq(applications.orgId, m.orgId), search ? or(ilike(candidates.name, like), ilike(candidates.email, like), ilike(candidates.phone, like)) : or(...conds)))
      .orderBy(desc(applications.receivedAt))
      .limit(search ? 20 : 300);
    if (!rows.length) {
      console.log(search ? `  No candidate matches "${search}".` : '  No candidates are assigned to them, for their jobs, or booked with them.');
      continue;
    }
    const ids = rows.map((r) => r.id);
    const evals = await db.select({ id: aiEvaluations.applicationId, rec: aiEvaluations.recommendation, score: aiEvaluations.score }).from(aiEvaluations).where(inArray(aiEvaluations.applicationId, ids)).orderBy(asc(aiEvaluations.createdAt));
    const latest = new Map(evals.map((e) => [e.id, e])); // ascending, so the last one wins
    const shortlisted = new Set((await db.select({ id: applicationStageHistory.applicationId }).from(applicationStageHistory).where(and(inArray(applicationStageHistory.applicationId, ids), eq(applicationStageHistory.toStage, 'shortlisted')))).map((h) => h.id));

    let shown = 0;
    const hidden: string[] = [];
    for (const r of rows) {
      const e = latest.get(r.id);
      const mine = r.ownerUserId === user.id;
      const isBooked = bookedIds.has(r.id);
      const ok = m.role === 'interviewer' ? isBooked : (mine && (e?.rec === 'proceed' || shortlisted.has(r.id))) || isBooked;
      const ai = e ? `AI ${e.rec} ${e.score ?? '-'}/10` : 'not scored by AI';
      let why = '';
      if (ok) why = isBooked && !mine ? 'shown: booked to interview them' : e?.rec === 'proceed' ? 'shown: AI says Proceed' : 'shown: shortlisted by HR';
      else if (m.role === 'interviewer') why = 'HIDDEN: interviewers only see candidates booked with them';
      else if (!mine) why = `HIDDEN: assigned to ${r.ownerName ?? 'nobody'}, not to them. Fix: change the recruiter on the candidate page`;
      else if (!e) why = 'HIDDEN: not scored by AI yet. Fix: Score again on the candidate page, or Shortlist it';
      else why = `HIDDEN: AI said ${e.rec}. Fix: Shortlist it if they should see it`;
      if (ok) shown++;
      const line = `  ${ok ? '✓' : '✗'} ${r.name || '(no name)'} · ${r.role || 'no role'} · stage ${r.stage} · ${ai} · ${why}`;
      if (search || !ok) hidden.push(line);
    }
    if (!search) console.log(`  ${shown} shown, ${rows.length - shown} hidden${rows.length - shown ? ':' : '.'}`);
    for (const l of hidden) console.log(l);
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await database.close();
}
