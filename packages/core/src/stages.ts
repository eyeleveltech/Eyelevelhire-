// The one place that says which stage an application can move to next.
// Replaces the ten Sheet columns (Link Sent, Talked At, Interview Slot ...) that implied a state in the old app.

export const STAGES = [
  'received', // read from the inbox or added by hand, not yet scored
  'ai_scored', // Claude has scored it; waiting for a recruiter
  'shortlisted', // recruiter said yes; the screening link (or invitation) goes out next
  'screening_sent', // Tara link sent; reminders run while in this stage
  'screening_done', // talked to Tara and wants to go ahead; invitation to book goes out
  'interview_booked',
  'interviewed',
  'hired',
  'rejected', // closed: not taken forward after the CV
  'expired', // closed: no reply to the screening link in time
  'declined', // closed: candidate said no (not interested, or will not work on-site)
  'not_selected', // closed: interviewed but not hired
  'withdrawn', // closed: candidate pulled out at any point
] as const;

export type Stage = (typeof STAGES)[number];

export const CLOSED_STAGES: ReadonlySet<Stage> = new Set(['hired', 'rejected', 'expired', 'declined', 'not_selected', 'withdrawn']);

const OPEN_EXITS: Stage[] = ['rejected', 'withdrawn'];

export const TRANSITIONS: Readonly<Record<Stage, readonly Stage[]>> = {
  received: ['ai_scored', 'shortlisted', ...OPEN_EXITS],
  ai_scored: ['shortlisted', ...OPEN_EXITS],
  // a job with voice screening switched off goes straight to booking
  shortlisted: ['screening_sent', 'interview_booked', ...OPEN_EXITS],
  screening_sent: ['screening_done', 'expired', 'declined', 'interview_booked', ...OPEN_EXITS],
  screening_done: ['interview_booked', 'declined', ...OPEN_EXITS],
  // moving to another slot keeps the stage; a no-show can be sent back to booking
  interview_booked: ['interviewed', 'screening_done', 'not_selected', ...OPEN_EXITS],
  interviewed: ['hired', 'not_selected', 'interview_booked', 'withdrawn'],
  // closed stages can be reopened by a recruiter, back to where a decision is made
  hired: ['interviewed'],
  rejected: ['ai_scored', 'shortlisted'],
  expired: ['shortlisted', 'screening_sent'],
  declined: ['screening_done', 'shortlisted'],
  not_selected: ['interviewed'],
  withdrawn: ['ai_scored', 'shortlisted'],
};

export function isStage(x: unknown): x is Stage {
  return typeof x === 'string' && (STAGES as readonly string[]).includes(x);
}

export function canTransition(from: Stage, to: Stage): boolean {
  return TRANSITIONS[from].includes(to);
}

export class StageTransitionError extends Error {
  constructor(
    readonly from: Stage,
    readonly to: Stage,
  ) {
    super(`An application cannot move from "${from}" to "${to}".`);
    this.name = 'StageTransitionError';
  }
}

export function assertTransition(from: Stage, to: Stage): void {
  if (!canTransition(from, to)) throw new StageTransitionError(from, to);
}
