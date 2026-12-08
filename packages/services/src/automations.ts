// Everything the old 10-minute cron (api/cron.js) did, as tasks that run when they are due.
// Each task checks the application again before acting: if a recruiter changed something in the meantime, it does
// nothing. Each email has an idempotency key, so a retried task never sends twice.
import { and, asc, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';
import {
  CLOSED_STAGES,
  waBring,
  localDate,
  localStamp,
  nextSendTime,
  prettySlot,
  tzLabel,
  zonedParts,
  zonedToUtc,
  type OrgSettings,
} from '@eyelevel/core';
import {
  aiEvaluations,
  applications,
  bookings,
  candidates,
  documents,
  inboxConnections,
  messages,
  organizations,
  queue,
  tasks,
  type DbOrTx,
} from '@eyelevel/db';
import { moveStageTx } from './applications.ts';
import { admins, candidateEmail, candidateEmailParts, candidatePhone, ccPeople, firstName, loadApp, mintLink, person, roleOf, screeningOn, slotView, systemActor, venueLine, type AppContext } from './context.ts';
import { evaluate, monthSpendUsd, redecide, saveEvaluation } from './extract.ts';
import { GoogleAuthError } from './google.ts';
import { raiseAlert, runIntake } from './intake.ts';
import { sendEmail, NotConnectedError } from './mail.ts';
import { AiAccountError, type Deps } from './providers.ts';
import { screeningDeadline } from './screening.ts';
import { getSettings } from './settings.ts';
import { linkCode, sendWhatsApp, waDelivered } from './whatsapp.ts';

export type TaskRow = queue.TaskRow;
export type TaskHandler = (task: TaskRow) => Promise<void>;

interface P {
  applicationId?: string;
  bookingId?: string;
  previousBookingId?: string | null;
  round?: string;
  n?: number;
  from?: string;
  to?: string;
  reassigned?: boolean;
  ownerUserId?: string;
  day?: string;
  kind?: string;
  title?: string;
  message?: string;
}

const HOUR = 3600_000;

export function automationHandlers(deps: Deps): Record<string, TaskHandler> {
  const { db } = deps;
  const now = () => deps.now();
  const appUrl = deps.config.appUrl.replace(/\/$/, '');
  const adminLink = (path: string) => `${appUrl}/admin${path}`;

  /** Candidate emails only inside the sending window: re-queue for when it opens. */
  async function deferredToWindow(task: TaskRow, s: OrgSettings): Promise<boolean> {
    const at = nextSendTime(now(), s.company.timezone, s.automation.sendWindowStartHour, s.automation.sendWindowEndHour);
    if (at.getTime() <= now().getTime()) return false;
    await queue.enqueue(db, { name: task.name, orgId: task.orgId, payload: task.payload as Record<string, unknown>, runAt: at, dedupeKey: `${task.dedupeKey ?? task.id}:at:${at.getTime()}` });
    return true;
  }
  const windowTime = (s: OrgSettings, at: Date) => nextSendTime(at, s.company.timezone, s.automation.sendWindowStartHour, s.automation.sendWindowEndHour);

  async function ctx(task: TaskRow): Promise<AppContext | null> {
    const p = task.payload as P;
    return p.applicationId && task.orgId ? loadApp(db, task.orgId, p.applicationId) : null;
  }

  // ---------------------------------------------------------------- new application
  async function onCreated(task: TaskRow) {
    const c = await ctx(task);
    if (!c) return;
    const orgId = c.app.orgId;
    if (c.app.stage === 'received' && !c.evaluation && c.settings.ai.autoScore) await scoreApplication(deps, c);
    const fresh = (await loadApp(db, orgId, c.app.id))!;
    // the team leader is told only about candidates the AI recommends; the rest stay with HR
    if (fresh.settings.automation.leadEmails.enabled && fresh.app.ownerUserId && fresh.app.source !== 'test' && fresh.app.stage === 'ai_scored' && fresh.evaluation?.recommendation === 'proceed') {
      const bucket = Math.floor(now().getTime() / (2 * 60_000));
      await queue.enqueue(db, { name: 'leads.flush', orgId, payload: { ownerUserId: fresh.app.ownerUserId }, runAt: new Date(now().getTime() + 2 * 60_000), dedupeKey: `leads:${fresh.app.ownerUserId}:${bucket}` });
    }
  }

  // ---------------------------------------------------------------- a stage change starts the next automation
  async function onStageChanged(task: TaskRow) {
    const p = task.payload as P;
    const c = await ctx(task);
    if (!c || c.app.stage !== p.to) return; // moved again since: that move has its own task
    const orgId = c.app.orgId;
    const a = c.settings.automation;
    const round = task.id;
    if (p.to === 'shortlisted') {
      if (screeningOn(c)) {
        if (a.screeningLink) await queue.enqueue(db, { name: 'email.screening_link', orgId, payload: { applicationId: c.app.id, round }, runAt: windowTime(c.settings, now()), dedupeKey: `screening_link:${round}` });
      } else if (a.invitation.enabled) {
        await queue.enqueue(db, { name: 'email.invitation', orgId, payload: { applicationId: c.app.id, round }, runAt: windowTime(c.settings, now()), dedupeKey: `invitation:${round}` });
      }
    } else if (p.to === 'screening_done' && p.from === 'interview_booked') {
      // moved back from "booked" (no-show, or the interview is off): free the seat. No automatic invitation;
      // the recruiter decides and can use "Send again" on the candidate's page.
      if (c.booking) {
        await db.update(bookings).set({ status: 'cancelled', cancelledAt: now() }).where(eq(bookings.id, c.booking.id));
        await queue.enqueue(db, { name: 'booking.released', orgId, payload: { bookingId: c.booking.id }, dedupeKey: `released:${c.booking.id}` });
      }
    } else if (p.to === 'screening_done') {
      // the candidate has just talked to Tara: the invitation answers that, so it may go out at any hour
      if (a.invitation.enabled && !c.booking && c.app.interest !== 'no') {
        await queue.enqueue(db, { name: 'email.invitation', orgId, payload: { applicationId: c.app.id, round }, runAt: new Date(now().getTime() + a.invitation.afterMinutes * 60_000), dedupeKey: `invitation:${round}` });
      }
    } else if (p.to === 'interviewed' && c.booking) {
      await db.update(bookings).set({ status: 'completed' }).where(eq(bookings.id, c.booking.id));
    } else if (p.to && CLOSED_STAGES.has(p.to as never) && c.booking) {
      // closed while an interview was booked: free the seat and take them off the calendar
      await db.update(bookings).set({ status: 'cancelled', cancelledAt: now() }).where(eq(bookings.id, c.booking.id));
      await queue.enqueue(db, { name: 'booking.released', orgId, payload: { bookingId: c.booking.id }, dedupeKey: `released:${c.booking.id}` });
    }
    // not taken forward: a polite message after the set delay (time to undo a mistaken click first)
    if ((p.to === 'rejected' || p.to === 'not_selected') && a.rejection.enabled && c.app.source !== 'test') {
      const at = windowTime(c.settings, new Date(now().getTime() + a.rejection.afterHours * HOUR));
      await queue.enqueue(db, { name: 'email.rejection', orgId, payload: { applicationId: c.app.id, round }, runAt: at, dedupeKey: `rejection:${round}` });
    }
  }

  // ---------------------------------------------------------------- "not taken forward"
  async function rejection(task: TaskRow) {
    const c = await ctx(task);
    // reopened since, or switched off in the meantime: nothing goes out
    if (!c || (c.app.stage !== 'rejected' && c.app.stage !== 'not_selected') || !c.settings.automation.rejection.enabled) return;
    if (await deferredToWindow(task, c.settings)) return;
    const to = candidateEmail(c);
    const phone = candidatePhone(c);
    if (!to && !phone) return;
    const parts = candidateEmailParts(c);
    // once per application, however often it is reopened and closed again
    const key = `rejection:${c.app.id}`;
    if (to) await sendEmail(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'rejection', idempotencyKey: key, to, vars: { ...parts.vars, interviewed: c.app.stage === 'not_selected' }, data: parts.data });
    await sendWhatsApp(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'application_update', idempotencyKey: key, to: phone, group: 'rejection', params: [parts.vars.first_name, parts.vars.role] });
  }

  // ---------------------------------------------------------------- Tara link, reminders, expiry
  async function screeningLink(task: TaskRow) {
    const p = task.payload as P;
    const c = await ctx(task);
    if (!c || c.app.stage !== 'shortlisted' || !screeningOn(c) || !c.settings.automation.screeningLink) return;
    if (await deferredToWindow(task, c.settings)) return;
    const to = candidateEmail(c);
    const phone = candidatePhone(c);
    if (!to && !phone) return;
    const link = await mintLink(db, appUrl, c.app.orgId, c.app.id, now());
    const until = localDate(new Date(now().getTime() + c.settings.automation.linkValidDays * 86_400_000), c.settings.company.timezone);
    const parts = candidateEmailParts(c, { link });
    const key = `screening_link:${c.app.id}:${p.round}`;
    const outcome = to ? await sendEmail(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'screening_link', idempotencyKey: key, to, vars: { ...parts.vars, until }, data: parts.data }) : 'skipped';
    const wa = await sendWhatsApp(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'screening_link', idempotencyKey: key, to: phone, group: 'screeningLink', params: [parts.vars.first_name, parts.vars.role, until], button: linkCode(link) });
    if (!to && wa === 'failed') throw new Error('The Tara link could not be sent on WhatsApp, and the candidate has no email address');
    // emails off (or nothing could be sent): leave it shortlisted, nothing has started for the candidate
    if (outcome === 'skipped' && !waDelivered(wa)) return;
    await db.transaction(async (tx) => {
      const moved = await moveStageTx(tx, systemActor(c.app.orgId), c.app.id, 'screening_sent', 'Tara link sent', { onlyFrom: ['shortlisted'], now: now() });
      if (!moved) return;
      const a = c.settings.automation;
      if (a.reminder1.enabled) {
        await queue.enqueue(tx, { name: 'screening.reminder', orgId: c.app.orgId, payload: { applicationId: c.app.id, round: p.round, n: 1 }, runAt: windowTime(c.settings, new Date(now().getTime() + a.reminder1.afterHours * HOUR)), dedupeKey: `reminder:${p.round}:1` });
      }
      await queue.enqueue(tx, { name: 'screening.expire', orgId: c.app.orgId, payload: { applicationId: c.app.id, round: p.round }, runAt: new Date(now().getTime() + a.linkValidDays * 86_400_000), dedupeKey: `expire:${p.round}` });
    });
  }

  async function screeningReminder(task: TaskRow) {
    const p = task.payload as P;
    const c = await ctx(task);
    if (!c || c.app.stage !== 'screening_sent') return; // talked, booked, closed or expired since
    const a = c.settings.automation;
    const deadline = screeningDeadline(c);
    if (now() >= deadline) return;
    if ((p.n === 1 && !a.reminder1.enabled) || (p.n === 2 && !a.reminder2.enabled)) return;
    if (c.screening?.conversationId && c.screening.status === 'started') return; // they have talked; result pending
    if (await deferredToWindow(task, c.settings)) return;
    const to = candidateEmail(c);
    const phone = candidatePhone(c);
    if (!to && !phone) return;
    const link = await mintLink(db, appUrl, c.app.orgId, c.app.id, now());
    const parts = candidateEmailParts(c, { link });
    const key = p.n === 2 ? 'reminder_2' : 'reminder_1';
    const until = localDate(deadline, c.settings.company.timezone);
    if (to) await sendEmail(deps, { orgId: c.app.orgId, applicationId: c.app.id, key, idempotencyKey: `${key}:${c.app.id}:${p.round}`, to, vars: { ...parts.vars, until }, data: parts.data });
    await sendWhatsApp(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'screening_reminder', idempotencyKey: `${key}:${c.app.id}:${p.round}`, to: phone, group: 'reminders', params: [parts.vars.first_name, parts.vars.role, until], button: linkCode(link) });
    if (p.n === 1 && a.reminder2.enabled) {
      const at = windowTime(c.settings, new Date(now().getTime() + a.reminder2.afterHours * HOUR));
      if (at < deadline) await queue.enqueue(db, { name: 'screening.reminder', orgId: c.app.orgId, payload: { applicationId: c.app.id, round: p.round, n: 2 }, runAt: at, dedupeKey: `reminder:${p.round}:2` });
    }
  }

  async function screeningExpire(task: TaskRow) {
    const c = await ctx(task);
    if (!c || c.app.stage !== 'screening_sent') return;
    if (c.screening?.conversationId && c.screening.status === 'started') return; // talked at the last minute
    if (now() < screeningDeadline(c)) return; // the link was sent again later; that round has its own expiry
    await db.transaction((tx) =>
      moveStageTx(tx, systemActor(c.app.orgId), c.app.id, 'expired', `No conversation within ${c.settings.automation.linkValidDays} days`, { onlyFrom: ['screening_sent'], now: now() }),
    );
  }

  // ---------------------------------------------------------------- invitation to book
  async function invitation(task: TaskRow) {
    const p = task.payload as P;
    const c = await ctx(task);
    if (!c || c.booking || c.app.interest === 'no' || !c.settings.automation.invitation.enabled) return;
    const afterTalk = c.app.stage === 'screening_done';
    if (!afterTalk && !(c.app.stage === 'shortlisted' && !screeningOn(c))) return;
    if (!afterTalk && (await deferredToWindow(task, c.settings))) return;
    const to = candidateEmail(c);
    const phone = candidatePhone(c);
    if (!to && !phone) return;
    const link = await mintLink(db, appUrl, c.app.orgId, c.app.id, now());
    const parts = candidateEmailParts(c, { link });
    const key = `invitation:${c.app.id}:${p.round}`;
    if (to) await sendEmail(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'invitation', idempotencyKey: key, to, vars: { ...parts.vars, screened: afterTalk }, data: parts.data });
    await sendWhatsApp(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'interview_invite', idempotencyKey: key, to: phone, group: 'booking', params: [parts.vars.first_name, parts.vars.role, waBring(c.app.bringLaptop)], button: linkCode(link) });
  }

  // ---------------------------------------------------------------- bookings
  async function loadBooking(task: TaskRow) {
    const p = task.payload as P;
    if (!p.bookingId || !task.orgId) return null;
    const [b] = await db.select().from(bookings).where(and(eq(bookings.id, p.bookingId), eq(bookings.orgId, task.orgId)));
    if (!b) return null;
    const c = await loadApp(db, task.orgId, b.applicationId);
    return c ? { b, c } : null;
  }

  async function bookingConfirmed(task: TaskRow) {
    const p = task.payload as P;
    const r = await loadBooking(task);
    if (!r || r.b.status !== 'booked') return;
    const { b, c } = r;
    const orgId = c.app.orgId;
    // a slot change: a fresh link in the email so the newest email always works
    const link = await mintLink(db, appUrl, orgId, c.app.id, now());
    const parts = candidateEmailParts(c, { link });
    await sendEmail(deps, { orgId, applicationId: c.app.id, key: 'confirmation', idempotencyKey: `confirmation:${b.id}`, to: b.contactEmail, vars: parts.vars, data: parts.data });
    await sendWhatsApp(deps, { orgId, applicationId: c.app.id, key: 'interview_confirmed', idempotencyKey: `confirmation:${b.id}`, to: candidatePhone(c), group: 'booking', params: [parts.vars.first_name, parts.vars.role, parts.vars.day, `${parts.vars.time} ${parts.vars.tz}`.trim(), venueLine(c), waBring(c.app.bringLaptop)], button: linkCode(link) });
    await queue.enqueue(db, { name: 'booking.calendar', orgId, payload: { bookingId: b.id, previousBookingId: p.previousBookingId ?? null }, dedupeKey: `calendar:${b.id}` });
    await queue.enqueue(db, { name: 'booking.interviewer', orgId, payload: { bookingId: b.id }, dedupeKey: `interviewer:${b.id}` });
    // the morning-of reminder, unless they booked on the day itself
    const tz = c.settings.company.timezone;
    const d = zonedParts(b.startsAt, tz);
    const at = zonedToUtc(d.year, d.month, d.day, c.settings.automation.dayOfReminder.atHour, 0, tz);
    if (c.settings.automation.dayOfReminder.enabled && localDate(b.createdAt, tz) < localDate(b.startsAt, tz)) {
      await queue.enqueue(db, { name: 'booking.day_of', orgId, payload: { bookingId: b.id }, runAt: at, dedupeKey: `day_of:${b.id}` });
    }
  }

  async function calendarEvent(c: AppContext, b: typeof bookings.$inferSelect) {
    const s = c.settings;
    const minutes = Math.round((b.endsAt.getTime() - b.startsAt.getTime()) / 60_000);
    return {
      slotKey: b.slotKey,
      start: b.startsAt,
      end: b.endsAt,
      timeZone: s.company.timezone,
      title: `${s.company.companyName}: Interview`,
      location: b.location || s.company.address,
      description: `In-person interview at ${s.company.companyName}, about ${minutes} minutes.${s.company.mapUrl ? `\nMap: ${s.company.mapUrl}` : ''}\nPlease bring ${c.app.bringLaptop ? 'your laptop (you will do a short practical task on it after the interview), ' : ''}your CV and portfolio / work samples.`,
    };
  }

  /** Takes a person off a slot's event unless they still have another candidate in that slot. */
  async function leaveSlot(orgId: string, slotKey: string, userId: string | null, exceptBookingId: string) {
    if (!userId) return;
    const [still] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.orgId, orgId), eq(bookings.slotKey, slotKey), eq(bookings.status, 'booked'), eq(bookings.interviewerUserId, userId), ne(bookings.id, exceptBookingId)))
      .limit(1);
    if (still) return;
    const who = await person(db, orgId, userId);
    const p = await deps.providers(orgId);
    if (who && p.calendar) await p.calendar.removeGuest(slotKey, who.email);
  }

  async function bookingCalendar(task: TaskRow) {
    const p = task.payload as P;
    const r = await loadBooking(task);
    if (!r || r.b.status !== 'booked') return;
    const { b, c } = r;
    const prov = await deps.providers(c.app.orgId);
    if (!prov.calendar) throw new NotConnectedError('Google (for the calendar)');
    if (p.previousBookingId) {
      const [prev] = await db.select().from(bookings).where(eq(bookings.id, p.previousBookingId));
      if (prev) {
        if (prev.slotKey !== b.slotKey || prev.contactEmail.toLowerCase() !== b.contactEmail.toLowerCase()) await prov.calendar.removeGuest(prev.slotKey, prev.contactEmail);
        if (prev.slotKey !== b.slotKey) await leaveSlot(c.app.orgId, prev.slotKey, prev.notifiedInterviewerId, prev.id);
      }
    }
    const eventId = await prov.calendar.addGuest(await calendarEvent(c, b), b.contactEmail);
    await db.update(bookings).set({ calendarEventId: eventId }).where(eq(bookings.id, b.id));
  }

  async function bookingInterviewer(task: TaskRow) {
    const p = task.payload as P;
    const r = await loadBooking(task);
    if (!r || r.b.status !== 'booked') return;
    const { b, c } = r;
    const orgId = c.app.orgId;
    const who = (await person(db, orgId, b.interviewerUserId)) ?? (await admins(db, orgId))[0] ?? null;
    if (!who) return;
    if (b.notifiedInterviewerId === who.userId && !p.reassigned) return;
    const prov = await deps.providers(orgId);
    // the previous interviewer leaves the slot unless they still have someone in it
    if (b.notifiedInterviewerId && b.notifiedInterviewerId !== who.userId) await leaveSlot(orgId, b.slotKey, b.notifiedInterviewerId, b.id);
    const tz = c.settings.company.timezone;
    const slot = slotView(b, tz);
    const e = c.evaluation;
    const sp = c.app.saidProfile;
    const cc = (await ccPeople(db, orgId)).map((x) => x.email).filter((x) => x.toLowerCase() !== who.email.toLowerCase());
    await sendEmail(deps, {
      orgId,
      applicationId: c.app.id,
      key: 'interviewer_booking',
      idempotencyKey: `interviewer:${b.id}:${who.userId}`,
      to: who.email,
      cc,
      vars: { first_name: firstName(who.name), name: b.contactName || c.candidate.name, role: roleOf(c), day: slot.day, time: slot.time, tz: slot.tz, reassigned: !!p.reassigned },
      data: {
        slot,
        role: roleOf(c),
        link: adminLink(`/candidates/${c.app.id}`),
        candidate: [
          { label: 'Name', value: b.contactName || c.candidate.name },
          { label: 'Phone', value: b.contactPhone || c.candidate.phone || '' },
          { label: 'Email', value: b.contactEmail || c.candidate.email || '' },
        ],
        aiReview: [
          { label: 'Fit score', value: e?.score ? `${e.score} / 10 (${(e.recommendation ?? 'no suggestion').toUpperCase()})` : '' },
          { label: 'Strengths', value: e?.strengths ?? '' },
          { label: 'Gaps', value: e?.gaps ?? '' },
        ],
        tara: [
          { label: 'Location', value: sp.location ?? '' },
          { label: 'Fresher / working', value: sp.candidateStatus ?? '' },
          { label: 'Current CTC', value: sp.currentCtc ?? '' },
          { label: 'Expected CTC', value: sp.expectedCtc ?? '' },
          { label: 'Joining', value: sp.joiningDate ?? '' },
          { label: 'Summary', value: (c.screening?.summary ?? '').split('\n')[0]?.slice(0, 400) ?? '' },
        ],
      },
    });
    await sendWhatsApp(deps, {
      orgId,
      applicationId: c.app.id,
      key: 'team_interview_booked',
      idempotencyKey: `interviewer:${b.id}:${who.userId}`,
      to: who.phone,
      group: 'team',
      params: [firstName(who.name), b.contactName || c.candidate.name, roleOf(c), slot.day, `${slot.time} ${slot.tz}`.trim()],
      button: c.app.id,
    });
    await db.update(bookings).set({ notifiedInterviewerId: who.userId }).where(eq(bookings.id, b.id));
    if (prov.calendar) await prov.calendar.addGuest(await calendarEvent(c, b), who.email);
  }

  async function bookingDayOf(task: TaskRow) {
    const r = await loadBooking(task);
    if (!r || r.b.status !== 'booked' || r.c.app.stage !== 'interview_booked') return;
    const { b, c } = r;
    const tz = c.settings.company.timezone;
    if (!c.settings.automation.dayOfReminder.enabled) return;
    if (localDate(b.createdAt, tz) >= localDate(b.startsAt, tz)) return; // booked today: the confirmation is fresh
    if (b.startsAt.getTime() - now().getTime() <= HOUR) return;
    if (localDate(now(), tz) !== localDate(b.startsAt, tz)) return; // the interview moved to another day
    const parts = candidateEmailParts(c);
    await sendEmail(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'day_of', idempotencyKey: `day_of:${b.id}`, to: b.contactEmail, vars: parts.vars, data: parts.data });
    await sendWhatsApp(deps, { orgId: c.app.orgId, applicationId: c.app.id, key: 'interview_today', idempotencyKey: `day_of:${b.id}`, to: candidatePhone(c), group: 'reminders', params: [parts.vars.first_name, parts.vars.role, `${parts.vars.time} ${parts.vars.tz}`.trim(), venueLine(c), waBring(c.app.bringLaptop)] });
  }

  /** A cancelled interview: candidate and (if free) interviewer come off the calendar event. */
  async function bookingReleased(task: TaskRow) {
    const p = task.payload as P;
    if (!p.bookingId || !task.orgId) return;
    const [b] = await db.select().from(bookings).where(eq(bookings.id, p.bookingId));
    if (!b || b.status === 'booked') return;
    const prov = await deps.providers(task.orgId);
    if (!prov.calendar) return;
    await prov.calendar.removeGuest(b.slotKey, b.contactEmail);
    await leaveSlot(task.orgId, b.slotKey, b.notifiedInterviewerId, b.id);
  }

  // ---------------------------------------------------------------- recruiters: new leads
  async function leadsFlush(task: TaskRow) {
    const p = task.payload as P;
    if (!task.orgId || !p.ownerUserId) return;
    const orgId = task.orgId;
    const s = await getSettings(db, orgId);
    if (!s.automation.leadEmails.enabled) return;
    const owner = await person(db, orgId, p.ownerUserId);
    if (!owner) return;
    if (await deferredToWindow(task, s)) return;
    const since = new Date(now().getTime() - 7 * 86_400_000);
    let rows = await db
      .select({ id: applications.id, role: applications.roleApplied, receivedAt: applications.receivedAt, name: candidates.name, city: candidates.city, profile: applications.profile })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(
        and(
          eq(applications.orgId, orgId),
          eq(applications.ownerUserId, owner.userId),
          eq(applications.stage, 'ai_scored'),
          ne(applications.source, 'test'),
          gte(applications.createdAt, since),
          sql`not exists (select 1 from ${messages} m where m.org_id = ${applications.orgId} and m.idempotency_key = 'new_lead:' || ${applications.id}::text)`,
        ),
      );
    if (!rows.length) return;
    const evals = await db
      .select()
      .from(aiEvaluations)
      .where(inArray(aiEvaluations.applicationId, rows.map((r) => r.id)))
      .orderBy(asc(aiEvaluations.createdAt));
    const ev = new Map(evals.map((e) => [e.applicationId, e])); // oldest first, so each keeps its latest score
    // only the candidates the AI recommends (Proceed) are suggested to the team leader
    rows = rows.filter((r) => ev.get(r.id)?.recommendation === 'proceed');
    if (!rows.length) return;
    const tz = s.company.timezone;
    const rec = (id: string) => (ev.get(id)?.recommendation ?? '').toUpperCase();
    const score = (id: string) => String(ev.get(id)?.score ?? '');
    if (rows.length > s.automation.leadEmails.digestOver) {
      await sendEmail(deps, {
        orgId,
        key: 'lead_digest',
        idempotencyKey: `lead_digest:${owner.userId}:${task.id}`,
        to: owner.email,
        vars: { first_name: firstName(owner.name), count: rows.length },
        data: { link: adminLink('/candidates?owner=me&stage=ai_scored'), leads: rows.map((r) => ({ name: r.name, role: r.role, city: r.city ?? '', score: score(r.id), recommendation: rec(r.id) })) },
      });
      await sendWhatsApp(deps, { orgId, key: 'team_lead_digest', idempotencyKey: `lead_digest:${owner.userId}:${task.id}`, to: owner.phone, group: 'team', params: [firstName(owner.name), rows.length, rolesLine(rows.map((r) => r.role))] });
      // each lead is now covered by the summary
      await db
        .insert(messages)
        .values(rows.map((r) => ({ orgId, applicationId: r.id, templateKey: 'new_lead', idempotencyKey: `new_lead:${r.id}`, toAddress: owner.email, subject: 'Included in a summary email', status: 'skipped' as const, error: 'Included in a summary email' })))
        .onConflictDoNothing();
      return;
    }
    for (const r of rows) {
      const e = ev.get(r.id);
      await sendEmail(deps, {
        orgId,
        applicationId: r.id,
        key: 'new_lead',
        idempotencyKey: `new_lead:${r.id}`,
        to: owner.email,
        vars: { first_name: firstName(owner.name), name: r.name, role: r.role, score: score(r.id) || '-', recommendation: rec(r.id) },
        data: {
          link: adminLink(`/candidates/${r.id}`),
          secondaryLink: { href: adminLink('/candidates?owner=me'), text: 'My candidates' },
          lead: {
            name: r.name,
            recommendation: rec(r.id),
            rows: [
              { label: 'AI fit score', value: e?.score ? `${e.score} / 10` : '' },
              { label: 'Why', value: e?.why ?? '' },
              { label: 'Strengths', value: e?.strengths ?? '' },
              { label: 'Gaps', value: e?.gaps ?? '' },
            ],
            application: [
              { label: 'City', value: r.city ?? '' },
              { label: 'Expected pay (CV)', value: r.profile.expectedCtc ?? '' },
              { label: 'Portfolio / links', value: r.profile.portfolioLinks ?? '' },
              { label: 'Received', value: localStamp(r.receivedAt, tz) },
            ],
          },
        },
      });
      await sendWhatsApp(deps, { orgId, applicationId: r.id, key: 'team_new_lead', idempotencyKey: `new_lead:${r.id}`, to: owner.phone, group: 'team', params: [firstName(owner.name), r.name, r.role, e?.score ? `${e.score}/10` : 'not scored'], button: r.id });
    }
  }

  // ---------------------------------------------------------------- interviewers: today's schedule
  async function interviewersDaily(task: TaskRow) {
    const p = task.payload as P;
    if (!task.orgId || !p.day) return;
    const orgId = task.orgId;
    const s = await getSettings(db, orgId);
    if (!s.automation.interviewerDaySchedule.enabled) return;
    const tz = s.company.timezone;
    const rows = await db
      .select({ b: bookings, name: candidates.name, phone: candidates.phone, email: candidates.email, role: applications.roleApplied })
      .from(bookings)
      .innerJoin(applications, eq(applications.id, bookings.applicationId))
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(and(eq(bookings.orgId, orgId), eq(bookings.status, 'booked'), gte(bookings.startsAt, new Date(now().getTime() - 12 * HOUR)), lt(bookings.startsAt, new Date(now().getTime() + 36 * HOUR))));
    const today = rows.filter((r) => localDate(r.b.startsAt, tz) === p.day && r.b.interviewerUserId);
    const byPerson = new Map<string, typeof today>();
    for (const r of today) byPerson.set(r.b.interviewerUserId!, [...(byPerson.get(r.b.interviewerUserId!) ?? []), r]);
    for (const [userId, items] of byPerson) {
      const who = await person(db, orgId, userId);
      if (!who) continue;
      items.sort((a, b) => a.b.startsAt.getTime() - b.b.startsAt.getTime());
      const first = items[0]!.b;
      const view = slotView(first, tz);
      await sendEmail(deps, {
        orgId,
        key: 'interviewer_day',
        idempotencyKey: `interviewer_day:${userId}:${p.day}`,
        to: who.email,
        vars: { first_name: firstName(who.name), count: items.length, plural: items.length > 1, day: view.day, tz: tzLabel(tz, first.startsAt) },
        data: {
          schedule: items.map((it) => ({
            time: prettySlot(it.b.startsAt, Math.round((it.b.endsAt.getTime() - it.b.startsAt.getTime()) / 60_000), tz).time,
            name: it.b.contactName || it.name,
            role: it.role,
            phone: it.b.contactPhone || it.phone || '',
            email: it.b.contactEmail || it.email || '',
          })),
        },
      });
    }
  }

  // ---------------------------------------------------------------- admins: something needs fixing
  async function alertAdmin(task: TaskRow) {
    const p = task.payload as P;
    if (!task.orgId) return;
    const s = await getSettings(db, task.orgId);
    if (p.kind?.startsWith('ai_') && !s.automation.adminCreditAlert) return;
    for (const a of await admins(db, task.orgId)) {
      await sendEmail(deps, {
        orgId: task.orgId,
        key: 'alert',
        idempotencyKey: `alert:${p.kind}:${p.day}:${a.userId}`,
        to: a.email,
        vars: { title: p.title ?? 'Something needs attention', message: p.message ?? '' },
        data: {},
        ignoreSwitch: true, // internal: admins hear about problems even before cutover
      });
    }
  }

  async function intakePoll(task: TaskRow) {
    if (!task.orgId) return;
    const r = await runIntake(deps, task.orgId);
    deps.log('intake', { orgId: task.orgId, ...r });
  }

  async function rescore(task: TaskRow) {
    const c = await ctx(task);
    if (!c) return;
    await scoreApplication(deps, c);
  }

  /** Google refused our token (access revoked or expired): flag the connection so the panel asks to reconnect. */
  const guarded = (fn: TaskHandler): TaskHandler => async (task) => {
    try {
      await fn(task);
    } catch (err) {
      if (err instanceof GoogleAuthError && task.orgId) {
        await db.update(inboxConnections).set({ status: 'reconnect' }).where(eq(inboxConnections.orgId, task.orgId));
        deps.log('google needs reconnecting', { orgId: task.orgId });
      }
      throw err;
    }
  };

  const handlers: Record<string, TaskHandler> = {
    'application.created': onCreated,
    'application.stage_changed': onStageChanged,
    'application.rescore': rescore,
    'email.screening_link': screeningLink,
    'screening.reminder': screeningReminder,
    'screening.expire': screeningExpire,
    'email.invitation': invitation,
    'email.rejection': rejection,
    'booking.confirmed': bookingConfirmed,
    'booking.calendar': bookingCalendar,
    'booking.interviewer': bookingInterviewer,
    'booking.day_of': bookingDayOf,
    'booking.released': bookingReleased,
    'leads.flush': leadsFlush,
    'interviewers.daily': interviewersDaily,
    'alert.admin': alertAdmin,
    'intake.poll': intakePoll,
  };
  return Object.fromEntries(Object.entries(handlers).map(([k, fn]) => [k, guarded(fn)]));
}

/** Scores an application added by hand (or asked to be scored again) from its details and CV text. */
export async function scoreApplication(deps: Deps, c: AppContext): Promise<boolean> {
  const { db } = deps;
  const orgId = c.app.orgId;
  const p = await deps.providers(orgId);
  if (!p.ai) return false;
  const ai = c.settings.ai;
  if (ai.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, orgId, deps.now())) >= ai.monthlyBudgetUsd) return false;
  const docs = await db.select().from(documents).where(eq(documents.applicationId, c.app.id));
  const pr = c.app.profile;
  const body = [
    `Name: ${c.candidate.name}`,
    c.candidate.email ? `Email: ${c.candidate.email}` : '',
    c.candidate.phone ? `Phone: ${c.candidate.phone}` : '',
    c.candidate.city ? `City: ${c.candidate.city}` : '',
    `Role applied for: ${roleOf(c)}`,
    ...Object.entries(pr).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`),
  ]
    .filter(Boolean)
    .join('\n');
  let e;
  try {
    e = await evaluate(db, p.ai, orgId, { model: ai.model, companyName: c.settings.company.companyName, proceedAt: ai.proceedAt, holdAt: ai.holdAt }, {
      from: c.candidate.email ?? '',
      subject: `Application: ${roleOf(c)}`,
      date: localStamp(c.app.receivedAt, c.settings.company.timezone),
      body,
      attachmentNames: docs.map((d) => d.filename),
      cvText: docs.map((d) => d.extractedText ?? '').filter(Boolean).join('\n\n'),
    });
  } catch (err) {
    if (err instanceof AiAccountError) {
      await raiseAlert(db, orgId, `ai_${err.reason}`, err.reason === 'credit' ? 'Applications cannot be scored: AI credit has run out' : 'Applications cannot be scored: the AI key was refused', err.message, deps.now());
    }
    throw err;
  }
  if (c.position?.cutoffScore) e = redecide(e, { proceedAt: c.position.cutoffScore, holdAt: ai.holdAt });
  const ev = e;
  await db.transaction(async (tx) => {
    await saveEvaluation(tx, orgId, c.app.id, ev);
    await moveStageTx(tx, systemActor(orgId), c.app.id, 'ai_scored', `AI score ${ev.score ?? '-'}/10: ${ev.recommendation ?? 'no suggestion'}`, { onlyFrom: ['received'], now: deps.now() });
  });
  return true;
}

/**
 * Runs every minute in the worker: queues the recurring jobs that are due (inbox reading, the interviewers' morning
 * schedule) and tidies old finished tasks. The dedupe keys make it safe to run from several places at once.
 */
export async function scheduleRecurring(deps: Deps, db: DbOrTx = deps.db): Promise<void> {
  const now = deps.now();
  const orgs = await db.select({ id: organizations.id }).from(organizations);
  for (const { id: orgId } of orgs) {
    const s = await getSettings(db, orgId);
    const [conn] = await db.select({ id: inboxConnections.id, status: inboxConnections.status }).from(inboxConnections).where(eq(inboxConnections.orgId, orgId));
    if (conn?.status === 'active') {
      const every = s.automation.intakeEveryMinutes * 60_000;
      await queue.enqueue(db, { name: 'intake.poll', orgId, maxAttempts: 1, dedupeKey: `intake:${orgId}:${Math.floor(now.getTime() / every)}` });
    }
    const tz = s.company.timezone;
    const local = zonedParts(now, tz);
    if (s.automation.interviewerDaySchedule.enabled && local.hour >= s.automation.interviewerDaySchedule.atHour) {
      const day = localDate(now, tz);
      await queue.enqueue(db, { name: 'interviewers.daily', orgId, payload: { day }, dedupeKey: `interviewers_daily:${orgId}:${day}` });
    }
  }
  if (now.getUTCMinutes() === 0) {
    // keep a month of finished tasks for the admin panel
    await db.delete(tasks).where(and(inArray(tasks.status, ['done', 'cancelled']), lt(tasks.finishedAt, new Date(now.getTime() - 30 * 86_400_000))));
    // a failed inbox read is retried by the next scheduled one: keep only the last two days of those
    await db.delete(tasks).where(and(eq(tasks.name, 'intake.poll'), eq(tasks.status, 'failed'), lt(tasks.finishedAt, new Date(now.getTime() - 2 * 86_400_000))));
  }
}

/**
 * "Do not send the rejection message" when rejecting: the message is recorded as skipped under its key, so the
 * automation finds it already done and sends nothing (now or if the application is closed again later).
 */
export async function skipRejectionMessage(db: DbOrTx, orgId: string, applicationId: string): Promise<void> {
  const [row] = await db
    .select({ email: candidates.email, phone: candidates.phone })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(and(eq(applications.id, applicationId), eq(applications.orgId, orgId)));
  if (!row) return;
  const why = { status: 'skipped' as const, subject: 'Rejection message', error: 'Not sent: chosen when the candidate was rejected' };
  const rows = [
    ...(row.email ? [{ orgId, applicationId, templateKey: 'rejection', channel: 'email', idempotencyKey: `rejection:${applicationId}`, toAddress: row.email, ...why }] : []),
    ...(row.phone ? [{ orgId, applicationId, templateKey: 'application_update', channel: 'whatsapp', idempotencyKey: `wa:rejection:${applicationId}`, toAddress: row.phone, ...why }] : []),
  ];
  if (rows.length) await db.insert(messages).values(rows).onConflictDoNothing();
}

/** "Social Media Intern, Video Editor and 2 more": the distinct roles, for a one-line WhatsApp parameter. */
export function rolesLine(roles: string[]): string {
  const distinct = [...new Set(roles.map((r) => r.trim()).filter(Boolean))];
  if (!distinct.length) return 'Not given';
  const shown = distinct.slice(0, 3).join(', ');
  return distinct.length > 3 ? `${shown} and ${distinct.length - 3} more` : shown;
}
