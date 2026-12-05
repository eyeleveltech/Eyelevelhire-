// Interview slots and bookings (replaces api/slots.js, api/book.js and the Interview Slot column).
// A booking takes a per-slot lock inside the transaction, so two candidates cannot take the last seat together.
import { and, eq, gte, ne, sql } from 'drizzle-orm';
import { findSlot, localDate, normalizeEmail, openSlots, tzLabel, type Slot } from '@eyelevel/core';
import { bookings, candidates, queue, type DbOrTx } from '@eyelevel/db';
import { moveStageTx } from './applications.ts';
import { audit, type Actor } from './audit.ts';
import { firstName, loadApp, person, roleOf, screeningOn, systemActor, type AppContext } from './context.ts';
import { notFound, badRequest } from './errors.ts';
import type { Deps } from './providers.ts';
import { consentText, screeningDeadline } from './screening.ts';

/** How many active bookings each slot has, from now on. */
export async function bookedCounts(db: DbOrTx, orgId: string, now: Date, exceptApplicationId?: string): Promise<Record<string, number>> {
  const rows = await db
    .select({ key: bookings.slotKey, n: sql<number>`count(*)::int` })
    .from(bookings)
    .where(
      and(
        eq(bookings.orgId, orgId),
        eq(bookings.status, 'booked'),
        gte(bookings.startsAt, new Date(now.getTime() - 86_400_000)),
        exceptApplicationId ? ne(bookings.applicationId, exceptApplicationId) : undefined,
      ),
    )
    .groupBy(bookings.slotKey);
  return Object.fromEntries(rows.map((r) => [r.key, Number(r.n)]));
}

export type Phase = 'talk' | 'book' | 'declined' | 'expired' | 'closed';

/** What the candidate's page should show. */
export function phaseOf(c: AppContext, now: Date): Phase {
  const s = c.app.stage;
  if (s === 'interview_booked' || s === 'screening_done') return 'book';
  if (s === 'shortlisted') return screeningOn(c) ? 'talk' : 'book';
  if (s === 'screening_sent') {
    // the call happened but the result is still being worked out: let them book, as the old page did
    if (c.screening?.conversationId && c.screening.status === 'started') return 'book';
    return now > screeningDeadline(c) ? 'expired' : 'talk';
  }
  if (s === 'expired') return 'expired';
  if (s === 'declined' || s === 'withdrawn') return 'declined';
  return 'closed';
}

export interface CandidateState {
  valid: true;
  phase: Phase;
  first: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  laptop: boolean;
  declineReason: 'onsite' | 'not_interested' | '';
  linkValidDays: number;
  consentText: string;
  slots: { key: string; day: string; time: string; left: number }[];
  cap: number;
  current: string;
  contact: { name: string; phone: string } | null;
  company: { name: string; address: string; mapUrl: string; websiteUrl: string; privacyUrl: string; termsUrl: string; replyEmail: string; logoUrl: string; tz: string; slotMinutes: number };
}

export async function candidateState(deps: Deps, orgId: string, applicationId: string): Promise<CandidateState | null> {
  const c = await loadApp(deps.db, orgId, applicationId);
  if (!c) return null;
  const now = deps.now();
  const phase = phaseOf(c, now);
  const s = c.settings.scheduling;
  const tz = c.settings.company.timezone;
  let slots: Slot[] = [];
  if (phase === 'book') slots = openSlots(s, await bookedCounts(deps.db, orgId, now, applicationId), now, tz);
  const company = c.settings.company;
  return {
    valid: true,
    phase,
    first: firstName(c.booking?.contactName || c.candidate.name),
    name: c.booking?.contactName || c.candidate.name,
    email: c.booking?.contactEmail || c.candidate.email || '',
    phone: c.booking?.contactPhone || c.candidate.phone || '',
    role: roleOf(c),
    laptop: c.app.bringLaptop,
    declineReason: c.app.stage === 'declined' ? (c.app.onsiteOk === false ? 'onsite' : 'not_interested') : '',
    linkValidDays: c.settings.automation.linkValidDays,
    consentText: consentText(company.companyName),
    slots: slots.map((x) => ({ key: x.key, day: x.day, time: x.time, left: x.seatsLeft ?? 9999 })),
    cap: s.seatsPerSlot,
    current: c.booking?.slotKey ?? '',
    contact: c.owner?.phone ? { name: c.owner.name, phone: c.owner.phone } : null,
    company: {
      name: company.companyName,
      address: s.location || company.address,
      mapUrl: company.mapUrl,
      websiteUrl: company.websiteUrl,
      privacyUrl: company.privacyUrl,
      termsUrl: company.termsUrl,
      replyEmail: company.replyContactEmail,
      logoUrl: company.logoUrl || '/eyelevel-logo.png',
      tz: tzLabel(tz),
      slotMinutes: s.slotMinutes,
    },
  };
}

const STAFF_CAN_BOOK: string[] = ['shortlisted', 'screening_sent', 'screening_done', 'interview_booked'];

export interface BookInput {
  key: string;
  name: string;
  email: string;
  phone: string; // 10 digits
}

export type BookResult = { ok: true; msg: string; bookingId: string } | { ok: false; msg: string };

export async function bookSlot(deps: Deps, orgId: string, applicationId: string, input: BookInput, actor: Actor = systemActor(orgId)): Promise<BookResult> {
  const now = deps.now();
  // a recruiter may book for the candidate at any point before the interview (e.g. after a phone call)
  const staff = actor.userId !== null;
  const open = (c: AppContext) => (staff ? STAFF_CAN_BOOK.includes(c.app.stage) : phaseOf(c, now) === 'book');
  const c0 = await loadApp(deps.db, orgId, applicationId);
  if (!c0) return { ok: false, msg: 'This booking link is not valid. Reply to our email and we will help.' };
  if (!open(c0)) return { ok: false, msg: 'Booking is not open for this application. Reply to our email and we will help.' };
  if (c0.booking?.slotKey === input.key) return { ok: true, msg: 'You are already booked for this slot.', bookingId: c0.booking.id };

  return deps.db.transaction(async (tx) => {
    // one booking at a time per slot (and per application): the count below is then exact
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${orgId}:${input.key}`}))`);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`app:${applicationId}`}))`);
    const c = (await loadApp(tx, orgId, applicationId))!;
    if (!open(c)) return { ok: false, msg: 'Booking is not open for this application.' } as const;
    if (c.booking?.slotKey === input.key) return { ok: true, msg: 'You are already booked for this slot.', bookingId: c.booking.id } as const;
    const tz = c.settings.company.timezone;
    const slot = findSlot(openSlots(c.settings.scheduling, await bookedCounts(tx, orgId, now, applicationId), now, tz), input.key);
    if (!slot) return { ok: false, msg: 'That slot is no longer available. Please pick another.' } as const;
    if (slot.seatsLeft !== null && slot.seatsLeft <= 0) return { ok: false, msg: 'That slot just filled up. Please pick another.' } as const;

    const previous = c.booking;
    if (previous) await tx.update(bookings).set({ status: 'cancelled', cancelledAt: now }).where(eq(bookings.id, previous.id));
    // the interviewer: the recruiter who owns the application, else whoever interviewed the earlier booking
    const interviewer = (await person(tx, orgId, c.app.ownerUserId)) ?? (await person(tx, orgId, previous?.interviewerUserId));
    const [b] = await tx
      .insert(bookings)
      .values({
        orgId,
        applicationId,
        slotKey: slot.key,
        startsAt: slot.startsAt,
        endsAt: new Date(slot.startsAt.getTime() + c.settings.scheduling.slotMinutes * 60_000),
        interviewerUserId: interviewer?.userId ?? null,
        location: c.settings.scheduling.location || c.settings.company.address,
        contactName: input.name,
        contactEmail: input.email,
        contactPhone: input.phone,
        createdAt: now,
      })
      .returning({ id: bookings.id });
    // keep the candidate's record up to date with what they just confirmed, where it was empty
    if (!c.candidate.email || !c.candidate.phone) {
      await tx
        .update(candidates)
        .set({ email: c.candidate.email || normalizeEmail(input.email), phone: c.candidate.phone || input.phone, updatedAt: now })
        .where(eq(candidates.id, c.candidate.id));
    }
    if (c.app.stage !== 'interview_booked') {
      await moveStageTx(tx, actor, applicationId, 'interview_booked', `Booked ${slot.day}, ${slot.time}`, { onlyFrom: ['shortlisted', 'screening_sent', 'screening_done'], now });
    }
    await audit(tx, actor, previous ? 'booking.moved' : 'booking.created', { type: 'booking', id: b!.id }, previous ? { slotKey: previous.slotKey } : null, { slotKey: slot.key, applicationId });
    await queue.enqueue(tx, { name: 'booking.confirmed', orgId, payload: { bookingId: b!.id, previousBookingId: previous?.id ?? null }, dedupeKey: `booking:${b!.id}` });
    const msg = c.settings.automation.emailsEnabled
      ? `Booked for ${slot.day}, ${slot.time}. A confirmation and calendar invite are on the way to ${input.email}.`
      : `Booked for ${slot.day}, ${slot.time}.`;
    return { ok: true, msg, bookingId: b!.id } as const;
  });
}

/** A recruiter cancels an interview. The candidate goes back to booking (screening_done) unless a stage is given. */
export async function cancelBooking(deps: Deps, actor: Actor, bookingId: string, opts: { status?: 'cancelled' | 'no_show' } = {}): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const [b] = await tx.select().from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.orgId, actor.orgId))).for('update');
    if (!b) throw notFound('Interview not found');
    if (b.status !== 'booked') throw badRequest('This interview is not active.');
    await tx.update(bookings).set({ status: opts.status ?? 'cancelled', cancelledAt: deps.now() }).where(eq(bookings.id, b.id));
    await moveStageTx(tx, actor, b.applicationId, 'screening_done', opts.status === 'no_show' ? 'Did not attend' : 'Interview cancelled', { onlyFrom: ['interview_booked'], now: deps.now() });
    await audit(tx, actor, 'booking.cancelled', { type: 'booking', id: b.id }, { status: b.status }, { status: opts.status ?? 'cancelled' });
    await queue.enqueue(tx, { name: 'booking.released', orgId: actor.orgId, payload: { bookingId: b.id }, dedupeKey: `released:${b.id}` });
  });
}

/** Hands an interview to another interviewer: they are emailed and put on the calendar, the old one comes off. */
export async function reassignInterviewer(deps: Deps, actor: Actor, bookingId: string, userId: string): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const [b] = await tx.select().from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.orgId, actor.orgId))).for('update');
    if (!b) throw notFound('Interview not found');
    if (b.status !== 'booked') throw badRequest('This interview is not active.');
    const who = await person(tx, actor.orgId, userId);
    if (!who) throw badRequest('That person is not on the team.');
    if (b.interviewerUserId === userId) return;
    await tx.update(bookings).set({ interviewerUserId: userId }).where(eq(bookings.id, b.id));
    await audit(tx, actor, 'booking.interviewer_changed', { type: 'booking', id: b.id }, { interviewerUserId: b.interviewerUserId }, { interviewerUserId: userId });
    await queue.enqueue(tx, { name: 'booking.interviewer', orgId: actor.orgId, payload: { bookingId: b.id, reassigned: true }, dedupeKey: `interviewer:${b.id}:${userId}:${deps.now().getTime()}` });
  });
}

/** Admin view of the slots: seats taken and left. */
export async function slotOverview(deps: Deps, orgId: string, settings: AppContext['settings']) {
  const now = deps.now();
  const counts = await bookedCounts(deps.db, orgId, now);
  return openSlots(settings.scheduling, {}, now, settings.company.timezone).map((s) => ({
    key: s.key,
    day: s.day,
    time: s.time,
    date: localDate(s.startsAt, settings.company.timezone),
    booked: counts[s.key] ?? 0,
    capacity: settings.scheduling.seatsPerSlot || null,
  }));
}

