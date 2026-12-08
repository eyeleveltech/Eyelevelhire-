// Who sees which candidates. Owners, admins and viewers see all of them. A team leader (recruiter) is suggested a
// candidate only when it is for their own job and the AI said Proceed, or HR shortlisted it by hand; low scores stay
// with HR. Interviewers see the candidates they are booked to interview (recruiters too, for their bookings).
import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { Role } from '@eyelevel/core';
import { aiEvaluations, applications, applicationStageHistory, bookings, type Db } from '@eyelevel/db';
import { notFound } from '../errors.ts';

/** The latest AI suggestion for the application is Proceed. */
export const aiSaysProceed = sql`(select e.recommendation from ${aiEvaluations} e where e.application_id = ${applications.id} order by e.created_at desc limit 1) = 'proceed'`;

/** Someone shortlisted it at some point (every way forward goes through Shortlisted). */
export const everShortlisted = sql`exists (select 1 from ${applicationStageHistory} h where h.application_id = ${applications.id} and h.to_stage = 'shortlisted')`;

/** A condition on `applications` for what this person may see; undefined = everything. */
export function applicationScope(db: Db, a: { role: Role; userId: string }): SQL | undefined {
  const interviewing = inArray(applications.id, db.select({ id: bookings.applicationId }).from(bookings).where(eq(bookings.interviewerUserId, a.userId)));
  if (a.role === 'interviewer') return interviewing;
  if (a.role === 'recruiter') return or(and(eq(applications.ownerUserId, a.userId), or(aiSaysProceed, everShortlisted)), interviewing);
  return undefined;
}

/** Throws "not found" (not "forbidden": the candidate's existence is not given away) when it is out of scope. */
export async function assertVisible(db: Db, a: { orgId: string; role: Role; userId: string }, applicationId: string): Promise<void> {
  const [row] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.orgId, a.orgId), applicationScope(db, a)));
  if (!row) throw notFound('Application not found');
}
