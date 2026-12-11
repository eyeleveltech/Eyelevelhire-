// The database. Every table except `organizations` and `users` carries org_id, and every query filters on it.
// Enum values are written out here (not imported) so drizzle-kit can read this file on its own;
// test/schema.test.ts checks they match @eyelevel/core.
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => ts('created_at').notNull().defaultNow();
const updated = () => ts('updated_at').notNull().defaultNow();
const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });

// ---------- enums ----------
export const roleEnum = pgEnum('role', ['owner', 'admin', 'recruiter', 'interviewer', 'viewer']);
export const stageEnum = pgEnum('stage', [
  'received',
  'ai_scored',
  'shortlisted',
  'screening_sent',
  'screening_done',
  'interview_booked',
  'interviewed',
  'hired',
  'rejected',
  'expired',
  'declined',
  'not_selected',
  'withdrawn',
]);
export const sourceEnum = pgEnum('application_source', ['website_form', 'email', 'manual', 'import', 'test']);
export const positionStatusEnum = pgEnum('position_status', ['draft', 'open', 'closed']);
export const recommendationEnum = pgEnum('recommendation', ['proceed', 'hold', 'reject']);
export const interestEnum = pgEnum('interest', ['yes', 'no', 'unclear']);
export const screeningStatusEnum = pgEnum('screening_status', ['started', 'completed', 'ended_early', 'failed']);
export const bookingStatusEnum = pgEnum('booking_status', ['booked', 'cancelled', 'completed', 'no_show']);
export const messageStatusEnum = pgEnum('message_status', ['queued', 'sent', 'failed', 'skipped']);
export const taskStatusEnum = pgEnum('task_status', ['queued', 'running', 'done', 'failed', 'cancelled']);

// ---------- tenancy and team (replaces the Recruiters tab) ----------
export const organizations = pgTable('organizations', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  createdAt: created(),
});

/** One row per settings section (company, scheduling, automation, ai, screening); value checked by @eyelevel/core. */
export const orgSettings = pgTable(
  'org_settings',
  {
    orgId: orgRef(),
    section: text('section').notNull(),
    value: jsonb('value').notNull(),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updated(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.section] })],
);

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(), // stored lower-case
  name: text('name').notNull(),
  passwordHash: text('password_hash'),
  googleSub: text('google_sub').unique(),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  lastLoginAt: ts('last_login_at'),
  disabledAt: ts('disabled_at'),
  createdAt: created(),
});

export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    orgId: orgRef(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
    phone: text('phone'), // shown to candidates as their contact
    ccOnInterviews: boolean('cc_on_interviews').notNull().default(false), // replaces the /^akmal/ rule
    createdAt: created(),
  },
  (t) => [uniqueIndex('memberships_org_user').on(t.orgId, t.userId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(), // sha256 of the cookie value; the cookie itself is never stored
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: orgRef(),
    expiresAt: ts('expires_at').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: created(),
  },
  (t) => [index('sessions_user').on(t.userId)],
);

// ---------- jobs the company hires for (replaces lib/roles.txt, ROLE_QUESTIONS, routing columns) ----------
export const positions = pgTable(
  'positions',
  {
    id: id(),
    orgId: orgRef(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''), // markdown; given to the AI as the role brief
    mustHaves: text('must_haves').notNull().default(''), // e.g. "a portfolio link"; empty = none
    matchKeywords: text('match_keywords').array().notNull().default(sql`'{}'::text[]`), // map "role applied" text to this job
    cutoffScore: integer('cutoff_score'), // null = company default
    bringLaptop: boolean('bring_laptop').notNull().default(true),
    screeningEnabled: boolean('screening_enabled').notNull().default(true),
    screeningQuestion: text('screening_question').notNull().default(''),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }), // default recruiter
    status: positionStatusEnum('status').notNull().default('open'),
    // the careers page on the website (GET /v1/public/jobs), in the website's own shape
    onWebsite: boolean('on_website').notNull().default(false),
    slug: text('slug'), // /careers/<slug>; set when first shown on the website, then kept so links keep working
    publishedAt: ts('published_at'), // first shown on the website: the "date posted"
    department: text('department').notNull().default(''),
    employmentType: text('employment_type').notNull().default(''), // e.g. "Full-time · Internship · On-site"
    location: text('location').notNull().default(''),
    experience: text('experience').notNull().default(''),
    summary: text('summary').notNull().default(''), // one or two sentences for the list of openings
    responsibilities: text('responsibilities').array().notNull().default(sql`'{}'::text[]`),
    requirements: text('requirements').array().notNull().default(sql`'{}'::text[]`),
    qualities: text('qualities').array().notNull().default(sql`'{}'::text[]`),
    whatYouGet: text('what_you_get').array().notNull().default(sql`'{}'::text[]`),
    benefits: text('benefits').array().notNull().default(sql`'{}'::text[]`),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex('positions_org_title').on(t.orgId, t.title), uniqueIndex('positions_org_slug').on(t.orgId, t.slug)],
);

/** "Role applied contains <keyword>" -> recruiter. The fallback rule has keyword = '' and is_fallback = true. */
export const routingRules = pgTable(
  'routing_rules',
  {
    id: id(),
    orgId: orgRef(),
    keyword: text('keyword').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    priority: integer('priority').notNull().default(100),
    isFallback: boolean('is_fallback').notNull().default(false),
    createdAt: created(),
  },
  (t) => [index('routing_rules_org').on(t.orgId)],
);

// ---------- candidates and applications (replaces the Applications tab) ----------
export const candidates = pgTable(
  'candidates',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull().default(''),
    email: text('email'), // normalised, lower-case
    phone: text('phone'), // last 10 digits
    city: text('city'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index('candidates_org_email').on(t.orgId, t.email), index('candidates_org_phone').on(t.orgId, t.phone)],
);

export interface ExtractedProfile {
  totalExperienceYears?: string;
  currentCompany?: string;
  currentDesignation?: string;
  highestEducation?: string;
  institution?: string;
  graduationYear?: string;
  keySkills?: string;
  currentCtc?: string;
  expectedCtc?: string;
  noticePeriod?: string;
  portfolioLinks?: string;
  /** From the website form: every job and qualification the candidate listed. */
  experience?: string;
  education?: string;
}

export interface TranscriptTurn {
  role: string; // agent | user
  message: string;
  at: number | null; // seconds into the call
}

export interface SaidProfile {
  location?: string;
  candidateStatus?: string; // fresher / working
  currentCtc?: string;
  expectedCtc?: string;
  joiningDate?: string;
  travelOk?: boolean | null;
}

export const applications = pgTable(
  'applications',
  {
    id: id(),
    orgId: orgRef(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => candidates.id, { onDelete: 'cascade' }),
    positionId: uuid('position_id').references(() => positions.id, { onDelete: 'set null' }),
    roleApplied: text('role_applied').notNull().default(''), // as the candidate wrote it
    source: sourceEnum('source').notNull(),
    stage: stageEnum('stage').notNull().default('received'),
    stageChangedAt: ts('stage_changed_at').notNull().defaultNow(),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }), // assigned recruiter
    receivedAt: ts('received_at').notNull(),
    bringLaptop: boolean('bring_laptop').notNull().default(true),
    externalRef: text('external_ref'), // Gmail message id; stops the same email being read twice
    externalThreadId: text('external_thread_id'),
    profile: jsonb('profile').$type<ExtractedProfile>().notNull().default({}),
    saidProfile: jsonb('said_profile').$type<SaidProfile>().notNull().default({}),
    interest: interestEnum('interest'),
    onsiteOk: boolean('onsite_ok'),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    uniqueIndex('applications_org_external_ref').on(t.orgId, t.externalRef),
    index('applications_org_stage').on(t.orgId, t.stage),
    index('applications_org_received').on(t.orgId, t.receivedAt),
    index('applications_candidate').on(t.candidateId),
  ],
);

export const applicationStageHistory = pgTable(
  'application_stage_history',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    fromStage: stageEnum('from_stage'),
    toStage: stageEnum('to_stage').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }), // null = the system
    reason: text('reason').notNull().default(''),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [index('stage_history_application').on(t.applicationId, t.at)],
);

export const notes = pgTable(
  'notes',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    createdAt: created(),
  },
  (t) => [index('notes_application').on(t.applicationId)],
);

export const documents = pgTable(
  'documents',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('cv'),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageKey: text('storage_key').notNull(),
    sha256: text('sha256').notNull(),
    extractedText: text('extracted_text'),
    createdAt: created(),
  },
  (t) => [index('documents_application').on(t.applicationId)],
);

// ---------- AI ----------
export const aiPromptVersions = pgTable(
  'ai_prompt_versions',
  {
    id: id(),
    orgId: orgRef(),
    version: integer('version').notNull(),
    systemPrompt: text('system_prompt').notNull(),
    active: boolean('active').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
  },
  (t) => [uniqueIndex('ai_prompt_versions_org_version').on(t.orgId, t.version)],
);

export const aiEvaluations = pgTable(
  'ai_evaluations',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    model: text('model').notNull(),
    promptVersionId: uuid('prompt_version_id').references(() => aiPromptVersions.id, { onDelete: 'set null' }),
    score: integer('score'),
    mustHavesMet: boolean('must_haves_met'),
    mustHaveNote: text('must_have_note').notNull().default(''),
    recommendation: recommendationEnum('recommendation'),
    why: text('why').notNull().default(''),
    strengths: text('strengths').notNull().default(''),
    gaps: text('gaps').notNull().default(''),
    raw: jsonb('raw').notNull().default({}),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull().default(0),
    createdAt: created(),
  },
  (t) => [index('ai_evaluations_application').on(t.applicationId, t.createdAt)],
);

// ---------- voice screening with Tara ----------
export const screeningSessions = pgTable(
  'screening_sessions',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    consentAt: ts('consent_at').notNull(),
    consentText: text('consent_text').notNull(), // the exact wording the candidate agreed to
    conversationId: text('conversation_id').unique(),
    status: screeningStatusEnum('status').notNull().default('started'),
    candidateTurns: integer('candidate_turns').notNull().default(0),
    collected: jsonb('collected').notNull().default({}),
    summary: text('summary').notNull().default(''),
    /** The whole conversation, turn by turn (filled when the result comes back; older calls on first view). */
    transcript: jsonb('transcript').$type<TranscriptTurn[]>().notNull().default([]),
    durationSecs: integer('duration_secs'),
    startedAt: created(),
    completedAt: ts('completed_at'),
  },
  (t) => [index('screening_application').on(t.applicationId)],
);

/** The private link a candidate opens. Only the hash is stored; every email carries a fresh one. */
export const candidateTokens = pgTable(
  'candidate_tokens',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    purpose: text('purpose').notNull().default('candidate_portal'),
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
    createdAt: created(),
  },
  (t) => [index('candidate_tokens_application').on(t.applicationId)],
);

// ---------- interviews (replaces Slot Settings + Interview Slot / Booked At columns) ----------
export const bookings = pgTable(
  'bookings',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }),
    slotKey: text('slot_key').notNull(), // "2026-10-06 10:00" local, used to count seats
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    interviewerUserId: uuid('interviewer_user_id').references(() => users.id, { onDelete: 'set null' }),
    location: text('location').notNull().default(''),
    calendarEventId: text('calendar_event_id'),
    notifiedInterviewerId: uuid('notified_interviewer_id').references(() => users.id, { onDelete: 'set null' }), // who has been told
    contactName: text('contact_name').notNull().default(''),
    contactEmail: text('contact_email').notNull().default(''),
    contactPhone: text('contact_phone').notNull().default(''),
    status: bookingStatusEnum('status').notNull().default('booked'),
    createdAt: created(),
    cancelledAt: ts('cancelled_at'),
  },
  (t) => [
    // one live booking per application; moving slots cancels the old one first
    uniqueIndex('bookings_one_active').on(t.applicationId).where(sql`status = 'booked'`),
    index('bookings_org_slot').on(t.orgId, t.slotKey),
  ],
);

export const interviewFeedback = pgTable('interview_feedback', {
  id: id(),
  orgId: orgRef(),
  bookingId: uuid('booking_id')
    .notNull()
    .references(() => bookings.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  rating: integer('rating'), // 1-5
  recommendation: text('recommendation').notNull().default(''),
  notes: text('notes').notNull().default(''),
  createdAt: created(),
});

// ---------- messages (replaces lib/email.js text and every "... Sent" column) ----------
export const emailTemplates = pgTable(
  'email_templates',
  {
    id: id(),
    orgId: orgRef(),
    key: text('key').notNull(), // screening_link, reminder_1, invitation, confirmation, day_of ...
    subject: text('subject').notNull(),
    body: text('body').notNull(), // markdown with {{variables}}
    version: integer('version').notNull().default(1),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex('email_templates_org_key').on(t.orgId, t.key)],
);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    orgId: orgRef(),
    applicationId: uuid('application_id').references(() => applications.id, { onDelete: 'set null' }),
    templateKey: text('template_key').notNull(),
    channel: text('channel').notNull().default('email'), // email | whatsapp
    // e.g. "reminder_1:<application id>": the unique index makes a second send of the same email impossible
    idempotencyKey: text('idempotency_key').notNull(),
    toAddress: text('to_address').notNull(),
    cc: text('cc').notNull().default(''),
    subject: text('subject').notNull(),
    status: messageStatusEnum('status').notNull().default('queued'),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    sentAt: ts('sent_at'),
    createdAt: created(),
  },
  (t) => [uniqueIndex('messages_org_idempotency').on(t.orgId, t.idempotencyKey), index('messages_application').on(t.applicationId)],
);

// ---------- intake and integrations (replaces .env secrets and make_env.py) ----------
export const inboxConnections = pgTable('inbox_connections', {
  id: id(),
  orgId: orgRef(),
  provider: text('provider').notNull().default('google'),
  email: text('email').notNull(),
  refreshTokenEnc: text('refresh_token_enc').notNull(), // encrypted with MASTER_KEY
  searchQuery: text('search_query').notNull().default(''),
  earliestDate: text('earliest_date').notNull().default('2026-08-01'),
  lastPolledAt: ts('last_polled_at'),
  status: text('status').notNull().default('active'),
  createdAt: created(),
});

export const integrations = pgTable(
  'integrations',
  {
    id: id(),
    orgId: orgRef(),
    kind: text('kind').notNull(), // anthropic | elevenlabs
    configEnc: text('config_enc').notNull(), // encrypted JSON
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex('integrations_org_kind').on(t.orgId, t.kind)],
);

export const skippedMessages = pgTable(
  'skipped_messages',
  {
    id: id(),
    orgId: orgRef(),
    externalRef: text('external_ref').notNull(),
    reason: text('reason').notNull(),
    subject: text('subject').notNull().default(''),
    fromAddress: text('from_address').notNull().default(''),
    receivedAt: ts('received_at'),
    costMicroUsd: bigint('cost_micro_usd', { mode: 'number' }).notNull().default(0), // AI spent deciding it was not an application
    createdAt: created(),
  },
  (t) => [uniqueIndex('skipped_org_ref').on(t.orgId, t.externalRef)],
);

// ---------- control ----------
export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    orgId: orgRef(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(), // e.g. application.stage_changed, settings.updated
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    ip: text('ip'),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [index('audit_org_at').on(t.orgId, t.at), index('audit_entity').on(t.entityType, t.entityId)],
);

/**
 * The background job queue (Postgres instead of Redis). A task is added in the same transaction as the change
 * that caused it, so nothing is lost if the process dies in between. dedupe_key stops the same task twice.
 */
export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    payload: jsonb('payload').notNull().default({}),
    runAt: ts('run_at').notNull().defaultNow(),
    status: taskStatusEnum('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    dedupeKey: text('dedupe_key'),
    lockedAt: ts('locked_at'),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    createdAt: created(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    uniqueIndex('tasks_dedupe').on(t.dedupeKey),
    index('tasks_due').on(t.status, t.runAt),
  ],
);
