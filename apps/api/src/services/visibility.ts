// Who sees which candidates. Owners, admins and viewers see all of them. A team leader (recruiter) sees every
// candidate assigned to them, whatever the AI score (the "AI says Proceed" filter is only for their new-candidate
// alerts, see automations.ts). Interviewers see the candidates they are booked to interview (team leaders too).
import { and, eq, inArray, or, type SQL } from 'drizzle-orm';
import type { Role } from '@eyelevel/core';
import { applications, bookings, type Db } from '@eyelevel/db';
import { notFound } from '../errors.ts';

/** A condition on `applications` for what this person may see; undefined = everything. */
export function applicationScope(db: Db, a: { role: Role; userId: string }): SQL | undefined {
  const interviewing = inArray(applications.id, db.select({ id: bookings.applicationId }).from(bookings).where(eq(bookings.interviewerUserId, a.userId)));
  if (a.role === 'interviewer') return interviewing;
  if (a.role === 'recruiter') return or(eq(applications.ownerUserId, a.userId), interviewing);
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
