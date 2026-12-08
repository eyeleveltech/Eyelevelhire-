// Loads everything an automation or the candidate page needs about one application, in one place.
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { hashToken, newToken, prettySlot, tzLabel, tzLongName, type EmailData, type OrgSettings, type Vars } from '@eyelevel/core';
import {
  aiEvaluations,
  applications,
  bookings,
  candidates,
  candidateTokens,
  memberships,
  positions,
  screeningSessions,
  users,
  type DbOrTx,
} from '@eyelevel/db';
import type { Actor } from './audit.ts';
import { getSettings } from './settings.ts';

export const systemActor = (orgId: string): Actor => ({ orgId, userId: null });

export type AppRow = typeof applications.$inferSelect;
export type BookingRow = typeof bookings.$inferSelect;

export interface Person {
  userId: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  ccOnInterviews: boolean;
}

export interface AppContext {
  app: AppRow;
  candidate: typeof candidates.$inferSelect;
  position: typeof positions.$inferSelect | null;
  owner: Person | null;
  evaluation: typeof aiEvaluations.$inferSelect | null;
  booking: BookingRow | null;
  screening: typeof screeningSessions.$inferSelect | null;
  settings: OrgSettings;
}

export async function person(db: DbOrTx, orgId: string, userId: string | null | undefined): Promise<Person | null> {
  if (!userId) return null;
  const [r] = await db
    .select({ userId: users.id, name: users.name, email: users.email, phone: memberships.phone, role: memberships.role, cc: memberships.ccOnInterviews, disabled: users.disabledAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
  if (!r || r.disabled) return null;
  return { userId: r.userId, name: r.name, email: r.email, phone: r.phone ?? '', role: r.role, ccOnInterviews: r.cc };
}

/** Admins who asked to be copied on interview emails (replaces the /^akmal/ rule). */
export async function ccPeople(db: DbOrTx, orgId: string): Promise<Person[]> {
  const rows = await db
    .select({ userId: users.id, name: users.name, email: users.email, phone: memberships.phone, role: memberships.role, disabled: users.disabledAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.ccOnInterviews, true)));
  return rows.filter((r) => !r.disabled).map((r) => ({ userId: r.userId, name: r.name, email: r.email, phone: r.phone ?? '', role: r.role, ccOnInterviews: true }));
}

/** The owners and admins: they get alerts (AI out of credit, Google disconnected). */
export async function admins(db: DbOrTx, orgId: string): Promise<Person[]> {
  const rows = await db
    .select({ userId: users.id, name: users.name, email: users.email, phone: memberships.phone, role: memberships.role, cc: memberships.ccOnInterviews, disabled: users.disabledAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), or(eq(memberships.role, 'owner'), eq(memberships.role, 'admin'))));
  return rows.filter((r) => !r.disabled).map((r) => ({ userId: r.userId, name: r.name, email: r.email, phone: r.phone ?? '', role: r.role, ccOnInterviews: r.cc }));
}

export async function loadApp(db: DbOrTx, orgId: string, applicationId: string): Promise<AppContext | null> {
  const [row] = await db
    .select({ app: applications, candidate: candidates, position: positions })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .leftJoin(positions, eq(positions.id, applications.positionId))
    .where(and(eq(applications.id, applicationId), eq(applications.orgId, orgId)));
  if (!row) return null;
  const [evaluation] = await db.select().from(aiEvaluations).where(eq(aiEvaluations.applicationId, applicationId)).orderBy(desc(aiEvaluations.createdAt)).limit(1);
  const [booking] = await db.select().from(bookings).where(and(eq(bookings.applicationId, applicationId), eq(bookings.status, 'booked')));
  const [screening] = await db.select().from(screeningSessions).where(eq(screeningSessions.applicationId, applicationId)).orderBy(desc(screeningSessions.startedAt)).limit(1);
  return {
    app: row.app,
    candidate: row.candidate,
    position: row.position,
    owner: await person(db, orgId, row.app.ownerUserId),
    evaluation: evaluation ?? null,
    booking: booking ?? null,
    screening: screening ?? null,
    settings: await getSettings(db, orgId),
  };
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || 'there';
export const roleOf = (c: AppContext) => c.app.roleApplied || c.position?.title || 'the role you applied for';
/** Is voice screening on for this application (company switch and the job's own switch)? */
export const screeningOn = (c: AppContext) => c.settings.screening.enabled && (c.position?.screeningEnabled ?? true);

/** Where candidate emails go: the address they confirmed when booking, else the one they applied with. */
export const candidateEmail = (c: AppContext) => (c.booking?.contactEmail || c.candidate.email || '').trim();
/** The phone to WhatsApp: the one given when booking, else the one from the application. */
export const candidatePhone = (c: AppContext) => (c.booking?.contactPhone || c.candidate.phone || '').trim();
/** Where the interview is, on one line (for WhatsApp). */
export const venueLine = (c: AppContext) => {
  const v = c.settings.scheduling.location || c.settings.company.address;
  return c.settings.company.mapUrl ? `${v} (map: ${c.settings.company.mapUrl})` : v;
};

/** A fresh private link for the candidate page. Links stay valid 60 days; the stage decides what the page allows. */
export async function mintLink(db: DbOrTx, appUrl: string, orgId: string, applicationId: string, now: Date): Promise<string> {
  const token = newToken(18);
  await db.insert(candidateTokens).values({ orgId, applicationId, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + 60 * 86_400_000) });
  return `${appUrl.replace(/\/$/, '')}/c/${token}`;
}

export async function resolveToken(db: DbOrTx, token: string, now: Date): Promise<{ orgId: string; applicationId: string } | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [row] = await db
    .select({ orgId: candidateTokens.orgId, applicationId: candidateTokens.applicationId })
    .from(candidateTokens)
    .where(and(eq(candidateTokens.tokenHash, hashToken(token)), isNull(candidateTokens.revokedAt), or(isNull(candidateTokens.expiresAt), gt(candidateTokens.expiresAt, now))));
  return row ?? null;
}

/** The slot as people see it: "Tue, 6 Oct", "10:00 AM to 11:00 AM", "IST". */
export function slotView(b: Pick<BookingRow, 'startsAt' | 'endsAt'>, tz: string) {
  const minutes = Math.round((b.endsAt.getTime() - b.startsAt.getTime()) / 60_000);
  return { ...prettySlot(b.startsAt, minutes, tz), tz: tzLabel(tz, b.startsAt), tzLong: tzLongName(tz, b.startsAt), minutes };
}

/** Variables and blocks shared by the candidate emails. */
export function candidateEmailParts(c: AppContext, extra: { link?: string } = {}): { vars: Vars; data: EmailData } {
  const role = roleOf(c);
  const name = c.booking?.contactName || c.candidate.name;
  const slot = c.booking ? slotView(c.booking, c.settings.company.timezone) : undefined;
  const contact = c.owner?.phone ? { name: c.owner.name, phone: c.owner.phone } : null;
  const s = c.settings.scheduling;
  const hours = `${clock12(s.firstSlotHour * 60)} to ${clock12(s.lastSlotHour * 60 + s.slotMinutes)}`;
  return {
    vars: {
      first_name: firstName(name),
      candidate_name: name,
      role,
      link: extra.link ?? '',
      laptop: c.app.bringLaptop,
      day: slot?.day ?? '',
      time: slot?.time ?? '',
      tz: slot?.tz ?? tzLabel(c.settings.company.timezone),
      screened: !!c.screening && c.screening.status === 'completed',
    },
    data: {
      link: extra.link,
      laptop: c.app.bringLaptop,
      contact,
      slot,
      role,
      details: [
        { label: 'Position', value: role },
        { label: 'Format', value: `In-person interview, about ${s.slotMinutes === 60 ? '1 hour' : `${s.slotMinutes} minutes`}` },
        { label: 'Availability', value: `${weekdaysLabel(s.openWeekdays)}, ${hours} (${tzLabel(c.settings.company.timezone)})` },
        { label: 'Venue', value: s.location || c.settings.company.address },
        ...(c.settings.company.mapUrl ? [{ label: 'Map', value: c.settings.company.mapUrl }] : []),
      ],
    },
  };
}

const clock12 = (min: number) => {
  const h = Math.floor(min / 60) % 24;
  return `${h % 12 || 12}:${String(min % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

const WD = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export function weekdaysLabel(days: number[]): string {
  const d = [...new Set(days)].sort();
  const contiguous = d.every((x, i) => i === 0 || x === d[i - 1]! + 1);
  if (d.length > 2 && contiguous) return `${WD[d[0]! - 1]} to ${WD[d.at(-1)! - 1]}`;
  return d.map((x) => WD[x - 1]).join(', ');
}
