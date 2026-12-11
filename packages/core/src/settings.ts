// Every value that was a constant in the old app (lib/google.js, api/cron.js, lib/talk.js, Slot Settings tab)
// becomes a company setting here. Defaults = today's behaviour, so nothing changes until an admin edits them.
import { z } from 'zod';
import { isValidTimeZone } from './time.ts';

const hour = z.number().int().min(0).max(24);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const companySchema = z.object({
  companyName: z.string().min(1).max(120),
  timezone: z.string().refine(isValidTimeZone, 'Unknown time zone'),
  address: z.string().max(400),
  mapUrl: z.string().url().or(z.literal('')),
  logoUrl: z.string().url().or(z.literal('')),
  websiteUrl: z.string().url().or(z.literal('')),
  privacyUrl: z.string().url().or(z.literal('')),
  termsUrl: z.string().url().or(z.literal('')),
  senderName: z.string().max(120),
  senderEmail: z.string().email().or(z.literal('')),
  replyContactEmail: z.string().email().or(z.literal('')),
  /** "About the company" on every job page of the website. */
  aboutForJobs: z.string().max(3000),
});
export type CompanySettings = z.infer<typeof companySchema>;

export const schedulingSchema = z
  .object({
    seatsPerSlot: z.number().int().min(0).max(500), // 0 = no limit
    bookingWindowDays: z.number().int().min(1).max(90),
    openWeekdays: z.array(z.number().int().min(1).max(7)).min(1), // 1 = Monday ... 7 = Sunday
    firstSlotHour: hour,
    lastSlotHour: hour, // the last slot STARTS at this hour
    slotMinutes: z.number().int().min(15).max(240),
    minNoticeHours: z.number().min(0).max(168),
    blockedDates: z.array(ymd),
    location: z.string().max(400), // shown in the calendar event; empty = company address
  })
  .refine((s) => s.lastSlotHour >= s.firstSlotHour, { message: 'Last slot must not be before the first', path: ['lastSlotHour'] });
export type SchedulingSettings = z.infer<typeof schedulingSchema>;

export const automationSchema = z
  .object({
    /** Master switch. Off = nothing is emailed (each email is logged as skipped). Turn on only after the old app stops sending. */
    emailsEnabled: z.boolean(),
    /** How often the hiring inbox is read for new applications, in minutes. */
    intakeEveryMinutes: z.number().int().min(2).max(1440),
    sendWindowStartHour: hour, // candidate emails only inside this window (local time)
    sendWindowEndHour: hour,
    screeningLink: z.boolean(), // email the Tara link when a candidate is shortlisted
    reminder1: z.object({ enabled: z.boolean(), afterHours: z.number().min(1).max(240) }),
    reminder2: z.object({ enabled: z.boolean(), afterHours: z.number().min(1).max(240) }), // after reminder 1
    linkValidDays: z.number().int().min(1).max(60),
    invitation: z.object({ enabled: z.boolean(), afterMinutes: z.number().int().min(0).max(10080) }),
    dayOfReminder: z.object({ enabled: z.boolean(), atHour: hour }),
    interviewerDaySchedule: z.object({ enabled: z.boolean(), atHour: hour }),
    leadEmails: z.object({ enabled: z.boolean(), digestOver: z.number().int().min(1).max(100) }),
    adminCreditAlert: z.boolean(),
    /** A polite "not taken forward" email (and WhatsApp) to candidates moved to Rejected or Not selected. */
    rejection: z.object({ enabled: z.boolean(), afterHours: z.number().int().min(0).max(168) }),
    /** WhatsApp copies of the emails (needs WhatsApp connected in Integrations). The master switch above covers these too. */
    whatsapp: z.object({ screeningLink: z.boolean(), reminders: z.boolean(), booking: z.boolean(), team: z.boolean(), rejection: z.boolean() }),
  })
  .refine((s) => s.sendWindowEndHour > s.sendWindowStartHour, { message: 'Window must end after it starts', path: ['sendWindowEndHour'] });
export type AutomationSettings = z.infer<typeof automationSchema>;

export const aiSchema = z
  .object({
    model: z.string().min(1),
    proceedAt: z.number().int().min(1).max(10),
    holdAt: z.number().int().min(1).max(10),
    monthlyBudgetUsd: z.number().min(0), // 0 = no cap
    autoScore: z.boolean(),
  })
  .refine((s) => s.holdAt <= s.proceedAt, { message: 'Hold cutoff must not be above the proceed cutoff', path: ['holdAt'] });
export type AiSettings = z.infer<typeof aiSchema>;

export const screeningSchema = z.object({
  enabled: z.boolean(),
  minCandidateTurns: z.number().int().min(1).max(20), // fewer replies = "ended early, can retry"
  requireOnsite: z.boolean(), // saying no to on-site work closes the application
  defaultQuestion: z.string().max(400),
});
export type ScreeningSettings = z.infer<typeof screeningSchema>;

export interface OrgSettings {
  company: CompanySettings;
  scheduling: SchedulingSettings;
  automation: AutomationSettings;
  ai: AiSettings;
  screening: ScreeningSettings;
}

export const settingsSchemas = {
  company: companySchema,
  scheduling: schedulingSchema,
  automation: automationSchema,
  ai: aiSchema,
  screening: screeningSchema,
} as const;
export type SettingsSection = keyof typeof settingsSchemas;
export const SETTINGS_SECTIONS = Object.keys(settingsSchemas) as SettingsSection[];

export function defaultSettings(): OrgSettings {
  return {
    company: {
      companyName: 'EyeLevel Growth Studio',
      timezone: 'Asia/Kolkata',
      address:
        'Eyelevel Growth Studio, 43, 2nd Cross Street, 2nd Main Road, Navarathna Garden, Defence Colony, Ekkatuthangal, Chennai, Tamil Nadu 600032',
      mapUrl: 'https://share.google/7tEkFGERhbnKeHfYC',
      logoUrl: '',
      websiteUrl: 'https://theeyelevelstudio.com',
      privacyUrl: 'https://theeyelevelstudio.com/privacy-policy',
      termsUrl: 'https://theeyelevelstudio.com/terms-and-condition',
      senderName: 'EyeLevel Growth Studio HR',
      senderEmail: 'hr@eyelevelstudio.in',
      replyContactEmail: 'hr@eyelevelstudio.in',
      aboutForJobs:
        "EyeLevel was not built by an agency chasing clients. It was built by a marketing head who spent 15 years hiring agencies, and knowing exactly what they failed to deliver.\n\nWe're not your agency. We're your extended marketing team: one studio, full stack, zero handoffs, working across sports, healthcare, real estate, IT/SaaS, and automotive brands in Chennai and beyond.",
    },
    scheduling: {
      seatsPerSlot: 10,
      bookingWindowDays: 14,
      openWeekdays: [1, 2, 3, 4, 5, 6],
      firstSlotHour: 10,
      lastSlotHour: 16,
      slotMinutes: 60,
      minNoticeHours: 2,
      blockedDates: [],
      location: '',
    },
    automation: {
      emailsEnabled: false, // switched on at cutover, once the old app's scheduler is stopped
      intakeEveryMinutes: 10,
      sendWindowStartHour: 8,
      sendWindowEndHour: 21,
      screeningLink: true,
      reminder1: { enabled: true, afterHours: 24 },
      reminder2: { enabled: true, afterHours: 24 },
      linkValidDays: 7,
      invitation: { enabled: true, afterMinutes: 30 },
      dayOfReminder: { enabled: true, atHour: 7 },
      interviewerDaySchedule: { enabled: true, atHour: 7 },
      leadEmails: { enabled: false, digestOver: 3 }, // paused by Akmal on 5 Oct 2026
      adminCreditAlert: true,
      rejection: { enabled: false, afterHours: 24 }, // off until HR turns it on (the old app may still be emailing)
      whatsapp: { screeningLink: true, reminders: true, booking: true, team: true, rejection: true },
    },
    ai: { model: 'claude-haiku-4-5', proceedAt: 7, holdAt: 5, monthlyBudgetUsd: 0, autoScore: true },
    screening: {
      enabled: true,
      minCandidateTurns: 3,
      requireOnsite: true,
      defaultQuestion: 'What part of this role are you most excited about?',
    },
  };
}

const isPlain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/**
 * Fill any missing keys from the defaults (a stored section may predate a newly added setting), one level deep too:
 * a stored { whatsapp: { team: false } } still gets the newer whatsapp switches.
 */
export function withDefaults<S extends SettingsSection>(section: S, stored: unknown): OrgSettings[S] {
  const base = defaultSettings()[section] as unknown as Record<string, unknown>;
  if (!isPlain(stored)) return base as unknown as OrgSettings[S];
  const out: Record<string, unknown> = { ...base, ...stored };
  for (const [k, v] of Object.entries(base)) if (isPlain(v) && isPlain(stored[k])) out[k] = { ...v, ...stored[k] };
  return out as unknown as OrgSettings[S];
}
