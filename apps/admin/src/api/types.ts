// The shapes the API returns. Written out here (not imported from @eyelevel/core) because the workspace
// packages pull in Node modules. Source of truth: apps/api/src/routes/*.ts, packages/core, packages/db/src/schema.ts.

export const ROLES = ['owner', 'admin', 'recruiter', 'interviewer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'applications.read'
  | 'applications.read_salary'
  | 'applications.write'
  | 'positions.read'
  | 'positions.write'
  | 'settings.read'
  | 'settings.write'
  | 'members.read'
  | 'members.write'
  | 'integrations.write'
  | 'audit.read'
  | 'interviews.feedback';

export const STAGES = [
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
] as const;
export type Stage = (typeof STAGES)[number];
export const CLOSED_STAGES: ReadonlySet<Stage> = new Set<Stage>(['hired', 'rejected', 'expired', 'declined', 'not_selected', 'withdrawn']);

export type Recommendation = 'proceed' | 'hold' | 'reject';
export type Iso = string; // ISO timestamp as JSON gives it

export interface Me {
  user: { id: string; email: string; name: string; mustChangePassword: boolean };
  org: { id: string; name: string };
  role: Role;
  permissions: Permission[];
}

export interface ApiIssue {
  path: string;
  message: string;
}

// ---------- applications ----------
export interface CandidateLite {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
}

export interface ApplicationListItem {
  id: string;
  stage: Stage;
  stageChangedAt: Iso;
  roleApplied: string;
  positionId: string | null;
  positionTitle: string | null;
  source: string;
  receivedAt: Iso;
  ownerUserId: string | null;
  ownerName: string | null;
  candidate: CandidateLite;
  ai: { score: number | null; recommendation: Recommendation | null } | null;
  /** Another candidate record may be the same person (owners and admins only). */
  possibleDuplicate?: boolean;
}

export interface Page<T> {
  items: T[];
  nextOffset: number | null;
}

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
  experience?: string;
  education?: string;
  [k: string]: unknown;
}

export interface SaidProfile {
  location?: string;
  candidateStatus?: string;
  currentCtc?: string;
  expectedCtc?: string;
  joiningDate?: string;
  travelOk?: boolean | null;
  [k: string]: unknown;
}

export interface Evaluation {
  id: string;
  model: string;
  promptVersionId: string | null;
  score: number | null;
  mustHavesMet: boolean | null;
  mustHaveNote: string;
  recommendation: Recommendation | null;
  why: string;
  strengths: string;
  gaps: string;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
  createdAt: Iso;
}

export interface StageHistoryRow {
  id: string;
  fromStage: Stage | null;
  toStage: Stage;
  actorUserId: string | null;
  reason: string;
  at: Iso;
}

export interface NoteRow {
  id: string;
  body: string;
  createdAt: Iso;
  author: string | null;
}

export type BookingStatus = 'booked' | 'cancelled' | 'completed' | 'no_show';

export interface Booking {
  id: string;
  applicationId: string;
  slotKey: string;
  startsAt: Iso;
  endsAt: Iso;
  interviewerUserId: string | null;
  /** The interviewer's name (in the application detail), so it shows without the team list. */
  interviewerName?: string | null;
  location: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  status: BookingStatus;
  createdAt: Iso;
  cancelledAt: Iso | null;
}

export type MessageStatus = 'queued' | 'sent' | 'failed' | 'skipped';

export interface WaTemplateInfo {
  key: string;
  name: string;
  when: string;
  body: string;
  footer: string;
  /** A "Visit website" button; dynamic = its URL ends in {{1}}, filled in for each message. */
  button: { text: string; url: string; dynamic: boolean; example: string | null } | null;
  params: string[];
  example: string[];
}

export type MessageChannel = 'email' | 'whatsapp';

export interface MessageLite {
  id: string;
  channel: MessageChannel;
  templateKey: string;
  subject: string;
  toAddress: string;
  status: MessageStatus;
  error: string | null;
  sentAt: Iso | null;
  createdAt: Iso;
}

export interface DocumentRow {
  id: string;
  kind: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Iso;
}

export interface Screening {
  id: string;
  status: 'started' | 'completed' | 'ended_early' | 'failed';
  startedAt: Iso;
  completedAt: Iso | null;
  candidateTurns: number;
  summary: string;
  collected: Record<string, unknown>;
  conversationId: string | null;
  durationSecs: number | null;
}

export interface TranscriptTurn {
  role: string;
  message: string;
  at: number | null;
}

export interface DuplicateCandidate {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  matchedOn: ('email' | 'phone' | 'name')[];
  applications: { id: string; roleApplied: string; stage: Stage; receivedAt: Iso }[];
}

export interface ApplicationDetail {
  id: string;
  candidateId: string;
  positionId: string | null;
  roleApplied: string;
  source: string;
  stage: Stage;
  stageChangedAt: Iso;
  ownerUserId: string | null;
  ownerName?: string | null;
  receivedAt: Iso;
  bringLaptop: boolean;
  interest: 'yes' | 'no' | 'unclear' | null;
  onsiteOk: boolean | null;
  createdAt: Iso;
  updatedAt: Iso;
  profile: ExtractedProfile;
  saidProfile: SaidProfile;
  candidate: CandidateLite & { createdAt: Iso };
  evaluations: Evaluation[];
  history: StageHistoryRow[];
  notes: NoteRow[];
  bookings: Booking[];
  messages: MessageLite[];
  documents: DocumentRow[];
  otherApplications: { id: string; roleApplied: string; positionId: string | null; stage: Stage; receivedAt: Iso }[];
  /** Other candidate records that may be this person (owners and admins only). */
  duplicates: DuplicateCandidate[];
  screenings: Screening[];
  nextStages: Stage[];
}

// ---------- interviews ----------
export interface InterviewRow {
  id: string;
  applicationId: string;
  slotKey: string;
  startsAt: Iso;
  endsAt: Iso;
  status: BookingStatus;
  location: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  interviewerUserId: string | null;
  interviewer: string | null;
  role: string;
  stage: Stage;
  candidate: string;
}

export interface Feedback {
  id: string;
  rating: number | null;
  recommendation: 'hire' | 'maybe' | 'no' | '';
  notes: string;
  createdAt: Iso;
  author: string | null;
}

export interface SlotRow {
  key: string;
  day: string;
  time: string;
  date: string;
  booked: number;
  capacity: number | null;
}

// ---------- dashboard ----------
export interface Dashboard {
  stageCounts: Record<Stage, number>;
  open: number;
  newThisWeek: number;
  needsReview: number;
  funnel: { key: string; label: string; n: number }[];
  upcoming: { id: string; applicationId: string; startsAt: Iso; endsAt: Iso; name: string; role: string; interviewer: string | null }[];
  health: {
    emailsEnabled: boolean;
    google: { email: string; status: string; lastPolledAt: Iso | null } | null;
    ai: boolean;
    voice: boolean;
    failedTasks: number;
    failedEmails: number;
    aiSpentUsd: number;
    aiBudgetUsd: number;
  };
}

// ---------- jobs, team ----------
export type PositionStatus = 'draft' | 'open' | 'closed';
export interface Position {
  id: string;
  title: string;
  description: string;
  mustHaves: string;
  matchKeywords: string[];
  cutoffScore: number | null;
  bringLaptop: boolean;
  screeningEnabled: boolean;
  screeningQuestion: string;
  ownerUserId: string | null;
  status: PositionStatus;
  /** The website's careers page */
  onWebsite: boolean;
  slug: string | null;
  publishedAt: Iso | null;
  department: string;
  employmentType: string;
  location: string;
  experience: string;
  summary: string;
  responsibilities: string[];
  requirements: string[];
  qualities: string[];
  whatYouGet: string[];
  benefits: string[];
  createdAt: Iso;
  updatedAt: Iso;
}

/** What the AI read from a pasted job description (POST /positions/ai-draft). */
export type JobDraft = Pick<
  Position,
  'title' | 'department' | 'employmentType' | 'location' | 'experience' | 'summary' | 'responsibilities' | 'requirements' | 'qualities' | 'whatYouGet' | 'benefits' | 'description' | 'mustHaves' | 'matchKeywords' | 'screeningQuestion'
>;

export interface Member {
  id: string; // membership id
  userId: string;
  name: string;
  email: string;
  role: Role;
  phone: string | null;
  ccOnInterviews: boolean;
  lastLoginAt: Iso | null;
  disabled: Iso | null;
}

export interface RoutingRule {
  id: string;
  keyword: string;
  userId: string;
  priority: number;
  isFallback: boolean;
}

// ---------- settings ----------
export interface CompanySettings {
  companyName: string;
  timezone: string;
  address: string;
  mapUrl: string;
  logoUrl: string;
  websiteUrl: string;
  privacyUrl: string;
  termsUrl: string;
  senderName: string;
  senderEmail: string;
  replyContactEmail: string;
  aboutForJobs: string;
}
export interface SchedulingSettings {
  seatsPerSlot: number;
  bookingWindowDays: number;
  openWeekdays: number[];
  firstSlotHour: number;
  lastSlotHour: number;
  slotMinutes: number;
  minNoticeHours: number;
  blockedDates: string[];
  location: string;
}
export interface AutomationSettings {
  emailsEnabled: boolean;
  intakeEveryMinutes: number;
  sendWindowStartHour: number;
  sendWindowEndHour: number;
  screeningLink: boolean;
  reminder1: { enabled: boolean; afterHours: number };
  reminder2: { enabled: boolean; afterHours: number };
  linkValidDays: number;
  invitation: { enabled: boolean; afterMinutes: number };
  dayOfReminder: { enabled: boolean; atHour: number };
  interviewerDaySchedule: { enabled: boolean; atHour: number };
  leadEmails: { enabled: boolean; digestOver: number };
  adminCreditAlert: boolean;
  rejection: { enabled: boolean; afterHours: number };
  whatsapp: { screeningLink: boolean; reminders: boolean; booking: boolean; team: boolean; rejection: boolean };
}
export interface AiSettings {
  model: string;
  proceedAt: number;
  holdAt: number;
  monthlyBudgetUsd: number;
  autoScore: boolean;
}
export interface ScreeningSettings {
  enabled: boolean;
  minCandidateTurns: number;
  requireOnsite: boolean;
  defaultQuestion: string;
}
export interface OrgSettings {
  company: CompanySettings;
  scheduling: SchedulingSettings;
  automation: AutomationSettings;
  ai: AiSettings;
  screening: ScreeningSettings;
}
export type SettingsSection = keyof OrgSettings;

// ---------- email templates ----------
export interface TemplateContent {
  subject: string;
  preheader: string;
  eyebrow: string;
  headline: string;
  body: string;
}
export interface TemplateListItem {
  key: string;
  name: string;
  audience: 'candidate' | 'internal';
  when: string;
  customized: boolean;
  version: number;
  updatedAt: Iso | null;
}
export interface TemplateDetail {
  key: string;
  name: string;
  audience: 'candidate' | 'internal';
  when: string;
  reason: string;
  variables: Record<string, string>;
  blocks: string[];
  defaults: TemplateContent;
  content: TemplateContent;
  customized: boolean;
  version: number;
}
export interface TemplatePreview {
  subject: string;
  html: string;
  text: string;
  warnings: string[];
}

// ---------- AI ----------
export interface PromptInfo {
  active: { id: string | null; version: number; systemPrompt: string };
  isDefault: boolean;
  defaultPrompt: string;
  openRoles: string;
  versions: { id: string; version: number; active: boolean; createdAt: Iso; createdBy: string | null; systemPrompt: string }[];
}
export type AiTestResult =
  | {
      ok: true;
      score: number | null;
      recommendation: Recommendation | null;
      why: string;
      strengths: string;
      gaps: string;
      mustHavesMet: boolean | null;
      mustHaveNote: string;
      extracted: Record<string, unknown>;
      costUsd: number;
    }
  | { ok: false; message: string };
export interface AiUsage {
  month: string;
  spentUsd: number;
  budgetUsd: number;
  model: string;
  scored: number;
  notApplications: number;
  tokensIn: number;
  tokensOut: number;
  daily: { day: string; scored: number; usd: number }[];
}

// ---------- integrations ----------
export interface Integrations {
  emailsEnabled: boolean;
  google: {
    configured: boolean;
    redirectUri: string;
    connected: boolean;
    email: string | null;
    status: string | null;
    searchQuery: string;
    defaultQuery: string;
    earliestDate: string | null;
    lastPolledAt: Iso | null;
  };
  anthropic: { connected: boolean; keyHint: string | null };
  elevenlabs: { connected: boolean; keyHint: string | null; agentId: string | null; webhookSecretSet: boolean; webhookUrl: string };
  whatsapp: {
    connected: boolean;
    phoneNumberId: string | null;
    tokenHint: string | null;
    language: string;
    apiVersion: string;
    templates: WaTemplateInfo[];
  };
}
export interface IntakeResult {
  found: number;
  todo: number;
  added: number;
  skipped: number;
  remaining: number;
  stoppedBecause?: string;
  errors: string[];
}
export interface SkippedMessage {
  id: string;
  externalRef: string;
  reason: string;
  subject: string;
  fromAddress: string;
  receivedAt: Iso | null;
  costMicroUsd: number;
  createdAt: Iso;
}

// ---------- activity ----------
export interface AuditRow {
  id: string;
  at: Iso;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  ip: string | null;
  actor: string | null;
}
export interface MessageRow {
  id: string;
  channel: MessageChannel;
  applicationId: string | null;
  templateKey: string;
  toAddress: string;
  cc: string;
  subject: string;
  status: MessageStatus;
  error: string | null;
  sentAt: Iso | null;
  createdAt: Iso;
  candidate: string | null;
}
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export interface TaskRow {
  id: string;
  name: string;
  payload: unknown;
  status: TaskStatus;
  attempts: number;
  lastError: string | null;
  runAt: Iso;
  finishedAt: Iso | null;
  createdAt: Iso;
}
