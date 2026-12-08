// Plain-English names for the system's codes: stages, roles, statuses, emails.
import type { BookingStatus, MessageStatus, Recommendation, Role, Stage } from '../api/types.ts';

export const STAGE_LABEL: Record<Stage, string> = {
  received: 'New',
  ai_scored: 'Needs review',
  shortlisted: 'Shortlisted',
  screening_sent: 'Tara link sent',
  screening_done: 'Talked to Tara',
  interview_booked: 'Interview booked',
  interviewed: 'Interviewed',
  hired: 'Hired',
  rejected: 'Rejected',
  expired: 'Link expired',
  declined: 'Declined',
  not_selected: 'Not selected',
  withdrawn: 'Withdrew',
};

/** What each stage means, for tooltips and the stage menu. */
export const STAGE_HINT: Record<Stage, string> = {
  received: 'Read from the inbox or added by hand. Not scored yet.',
  ai_scored: 'Scored by the AI. Waiting for a recruiter to decide.',
  shortlisted: 'A recruiter said yes. The Tara link (or the invitation) goes out next.',
  screening_sent: 'The Tara link was emailed. Reminders run while they are here.',
  screening_done: 'Talked to Tara and wants to go ahead. Invitation to book goes out.',
  interview_booked: 'Has an in-person interview slot.',
  interviewed: 'Came for the interview. Decide: hire or not.',
  hired: 'Closed: hired.',
  rejected: 'Closed: not taken forward after the CV.',
  expired: 'Closed: did not use the Tara link in time.',
  declined: 'Closed: said no (not interested, or will not work on-site).',
  not_selected: 'Closed: interviewed but not hired.',
  withdrawn: 'Closed: pulled out.',
};

/** Badge tone per stage. */
export type Tone = 'neutral' | 'review' | 'progress' | 'interview' | 'hired' | 'closed' | 'danger';
export const STAGE_TONE: Record<Stage, Tone> = {
  received: 'neutral',
  ai_scored: 'review',
  shortlisted: 'progress',
  screening_sent: 'progress',
  screening_done: 'progress',
  interview_booked: 'interview',
  interviewed: 'interview',
  hired: 'hired',
  rejected: 'danger',
  expired: 'closed',
  declined: 'closed',
  not_selected: 'closed',
  withdrawn: 'closed',
};

/** The verb on a "move to" button. */
export const STAGE_ACTION: Record<Stage, string> = {
  received: 'Move to New',
  ai_scored: 'Move to Needs review',
  shortlisted: 'Shortlist',
  screening_sent: 'Mark Tara link sent',
  screening_done: 'Mark talked to Tara',
  interview_booked: 'Mark interview booked',
  interviewed: 'Mark interviewed',
  hired: 'Hire',
  rejected: 'Reject',
  expired: 'Mark link expired',
  declined: 'Mark declined',
  not_selected: 'Not selected',
  withdrawn: 'Mark withdrawn',
};

export const REC_LABEL: Record<Recommendation, string> = { proceed: 'Proceed', hold: 'Hold', reject: 'Reject' };

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  recruiter: 'Recruiter',
  interviewer: 'Interviewer',
  viewer: 'Viewer',
};
export const ROLE_HINT: Record<Role, string> = {
  owner: 'Everything, including adding other owners.',
  admin: 'Everything except managing owners.',
  recruiter: "Team leader: sees the candidates assigned to them and works them: stages, notes, bookings. Gets new-candidate alerts only for the ones the AI recommends (Proceed).",
  interviewer: 'Sees only the interviews they are booked for, and gives feedback.',
  viewer: 'Read-only. No salary changes, no edits.',
};

export const BOOKING_LABEL: Record<BookingStatus, string> = {
  booked: 'Booked',
  cancelled: 'Cancelled',
  completed: 'Completed',
  no_show: 'Did not come',
};

export const MESSAGE_LABEL: Record<MessageStatus, string> = {
  queued: 'Waiting to send',
  sent: 'Sent',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const SOURCE_LABEL: Record<string, string> = {
  website_form: 'Website form',
  email: 'Email',
  manual: 'Added by hand',
  import: 'Imported',
  test: 'Test',
};

export const SCREENING_LABEL: Record<string, string> = {
  started: 'Started, not finished',
  completed: 'Completed',
  ended_early: 'Ended early (can retry)',
  failed: 'Failed',
};

export const TEMPLATE_NAME: Record<string, string> = {
  screening_link: 'Shortlisted: talk to Tara',
  reminder_1: 'Reminder 1',
  reminder_2: 'Final reminder',
  invitation: 'Interview invitation',
  confirmation: 'Interview confirmed',
  day_of: 'Morning-of reminder',
  rejection: 'Not taken forward',
  interviewer_booking: 'Interviewer: new booking',
  new_lead: 'New lead',
  lead_digest: 'New leads digest',
  interviewer_day: "Interviewer's day schedule",
  alert: 'Admin alert',
  // WhatsApp templates
  screening_reminder: 'Reminder: talk to Tara',
  interview_invite: 'Interview invitation',
  interview_confirmed: 'Interview confirmed',
  interview_today: 'Morning-of reminder',
  application_update: 'Not taken forward',
  team_new_lead: 'New lead',
  team_lead_digest: 'New leads digest',
  team_interview_booked: 'Interviewer: new booking',
};
export const templateName = (k: string) => TEMPLATE_NAME[k] ?? k;

export const TASK_LABEL: Record<string, string> = {
  'booking.confirmed': 'Send booking confirmation',
  'booking.released': 'Release a cancelled slot',
  'booking.interviewer': 'Tell the interviewer',
  'alert.admin': 'Email an alert to admins',
  'email.rejection': 'Send the rejection message',
};
export const taskName = (k: string) => TASK_LABEL[k] ?? k;

/** What each [[block]] draws, for the email editor's reference panel. */
export const BLOCK_HINT: Record<string, string> = {
  button: 'The main button with the candidate\'s private link. Write a label: [[button Schedule your interview]]',
  buttons: 'Two buttons side by side (the main link and a second one).',
  details: 'A short table of the interview details.',
  bring: 'The "please bring" list (laptop line only when the job needs it).',
  contact: 'The recruiter\'s name and phone number.',
  date_tile: 'The big date tile with day and time.',
  venue: 'The office address with the map link.',
  venue_line: 'One line with the office address.',
  map: 'A map link to the office.',
  today: 'The "today" card for the morning-of reminder.',
  interview_card: 'The interview card: date, time, place and map link.',
  candidate: 'The candidate\'s details (internal emails).',
  ai_review: 'The AI score, recommendation and reasons (internal emails).',
  tara: 'What the candidate told Tara (internal emails).',
  lead: 'One new lead with their application (internal emails).',
  lead_list: 'A list of new leads (digest email).',
  schedule: 'The interviewer\'s list of today\'s interviews.',
};

export const AUDIT_LABEL: Record<string, string> = {
  'auth.login': 'Logged in',
  'auth.password_changed': 'Changed their password',
  'member.added': 'Added a team member',
  'member.updated': 'Changed a team member',
  'member.removed': 'Removed a team member',
  'position.created': 'Created a job',
  'position.updated': 'Edited a job',
  'settings.updated': 'Changed settings',
  'routing_rules.replaced': 'Changed routing rules',
  'application.created': 'Added a candidate',
  'application.updated': 'Edited a candidate',
  'application.stage_changed': 'Moved a candidate',
  'note.added': 'Added a note',
  'document.uploaded': 'Uploaded a file',
  'booking.created': 'Booked an interview',
  'booking.moved': 'Moved an interview',
  'booking.cancelled': 'Cancelled an interview',
  'booking.interviewer_changed': 'Changed the interviewer',
  'interview.feedback': 'Gave interview feedback',
  'template.saved': 'Edited an email',
  'template.reset': 'Reset an email to default',
  'ai_prompt.saved': 'Saved AI instructions',
  'ai_prompt.activated': 'Switched AI instructions',
  'integration.saved': 'Saved an integration',
  'integration.removed': 'Removed an integration',
  'integration.google_updated': 'Changed the Gmail search',
  'intake.run': 'Read the inbox',
  'intake.retry': 'Asked to re-read an email',
  'task.retried': 'Retried a background task',
  'email.resent': 'Sent an email again',
  'screening.completed': 'Finished the Tara conversation',
  'candidate_link.created': 'Copied a candidate link',
};
export const auditLabel = (a: string) => AUDIT_LABEL[a] ?? a;
