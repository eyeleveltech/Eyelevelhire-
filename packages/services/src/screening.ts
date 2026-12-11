// The first-round conversation with Tara (ported from api/talk-start.js and api/talk-done.js).
// The result comes back two ways, whichever is first: the candidate's page asks for it when the call ends, and
// ElevenLabs posts it to our webhook (so it is saved even when the candidate closes the page early).
import { and, eq } from 'drizzle-orm';
import { localDate } from '@eyelevel/core';
import { applications, screeningSessions, type SaidProfile, type TranscriptTurn } from '@eyelevel/db';
import { moveStageTx } from './applications.ts';
import { audit } from './audit.ts';
import { firstName, loadApp, roleOf, screeningOn, systemActor, type AppContext } from './context.ts';
import type { Deps, VoiceConversation } from './providers.ts';

/** What the candidate agrees to before talking to Tara. Stored with the session as the record of consent. */
export const consentText = (companyName: string) =>
  `I understand this is an AI-generated conversation, and that everything said is transcribed and recorded for assessment purposes by ${companyName}'s hiring team. I have read the Privacy Policy and Terms.`;

/** Until when the Tara link works: the day it was sent + the link's validity. */
export function screeningDeadline(c: AppContext): Date {
  return new Date(c.app.stageChangedAt.getTime() + c.settings.automation.linkValidDays * 86_400_000);
}

const NO_BRIEF = 'No further details about this role are available. For any question about the role, say the HR team will answer it at the interview.';

/**
 * The job description as plain text for Tara ({{role_brief}}), so she can answer the candidate's questions about the
 * role. Markdown is removed (it is spoken, not shown) and the text is kept short enough for a voice prompt.
 */
export function roleBrief(description: string, mustHaves: string): string {
  const plain = description
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '- ')
    .replace(/[*_`>|]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const text = [plain, mustHaves.trim() ? `Must have: ${mustHaves.trim()}` : ''].filter(Boolean).join('\n');
  if (!text) return NO_BRIEF;
  return text.length > 1500 ? `${text.slice(0, 1500).replace(/\s+\S*$/, '')} ...` : text;
}

export type StartResult =
  | { ok: true; signedUrl: string; vars: Record<string, string> }
  | { ok: false; msg?: string; expired?: boolean; done?: boolean };

export async function startScreening(deps: Deps, orgId: string, applicationId: string, consent: boolean): Promise<StartResult> {
  if (consent !== true) return { ok: false, msg: 'Please tick the consent box before you start.' };
  const c = await loadApp(deps.db, orgId, applicationId);
  if (!c) return { ok: false, msg: 'This link is not valid.' };
  if (c.app.stage === 'screening_done' || c.app.stage === 'interview_booked') return { ok: false, done: true };
  if (c.app.stage === 'expired') return { ok: false, expired: true };
  if (c.app.stage !== 'screening_sent' || !screeningOn(c)) return { ok: false, msg: 'This conversation is not open right now.' };
  if (deps.now() > screeningDeadline(c)) return { ok: false, expired: true };
  const p = await deps.providers(orgId);
  if (!p.voice) return { ok: false, msg: 'The conversation could not be started. Please try again in a minute.' };

  let signedUrl: string;
  try {
    signedUrl = await p.voice.signedUrl();
  } catch (err) {
    // wrong key, agent deleted, out of credits ...: in the server log for the admin, a plain message for the candidate
    deps.log('tara could not start', { applicationId, agentId: p.voice.agentId, error: String((err as Error).message ?? err).slice(0, 300) });
    return { ok: false, msg: 'Tara is not available right now. Please try again in a few minutes. If it still does not work, reply to our message and we will help.' };
  }
  const [s] = await deps.db
    .insert(screeningSessions)
    .values({ orgId, applicationId, consentAt: deps.now(), consentText: consentText(c.settings.company.companyName) })
    .returning({ id: screeningSessions.id });
  const exp = c.app.profile.totalExperienceYears;
  const name = c.candidate.name;
  return {
    ok: true,
    signedUrl,
    // the variables the agent's script uses ({{first_name}}, {{role}} ...). booking_code ties the call to this session.
    vars: {
      candidate_name: name,
      first_name: firstName(name),
      role: roleOf(c),
      applied_date: localDate(c.app.receivedAt, c.settings.company.timezone),
      exp_hint: exp ? `Your application mentions about ${exp} years. Can you confirm that?` : 'Do you have any work or internship experience in this area?',
      role_question: c.position?.screeningQuestion || c.settings.screening.defaultQuestion,
      role_brief: roleBrief(c.position?.description ?? '', c.position?.mustHaves ?? ''),
      booking_code: s!.id,
    },
  };
}

export type FinishResult = { ok: true; done: false } | { ok: true; done: true; completed: boolean; interested: boolean } | { ok: false; msg: string };

const RUNNING = ['initiated', 'in-progress', 'processing'];

/** Called by the candidate's page after the call, every few seconds until the analysis is ready. */
export async function finishScreening(deps: Deps, orgId: string, applicationId: string, conversationId: string, attempt: number): Promise<FinishResult> {
  const c = await loadApp(deps.db, orgId, applicationId);
  if (!c) return { ok: false, msg: 'This link is not valid.' };
  if (c.screening?.status === 'completed' || c.app.stage === 'screening_done' || c.app.stage === 'interview_booked') {
    return { ok: true, done: true, completed: true, interested: c.app.interest !== 'no' };
  }
  if (c.app.stage === 'declined') return { ok: true, done: true, completed: true, interested: false };
  const id = conversationId.trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) return { ok: false, msg: 'Conversation not found.' };
  const p = await deps.providers(orgId);
  if (!p.voice) return { ok: false, msg: 'Conversation not found.' };
  const conv = await p.voice.getConversation(id);
  if (conv.agentId && conv.agentId !== p.voice.agentId) return { ok: false, msg: 'Conversation not found.' };
  const session = await sessionFor(deps, applicationId, conv);
  if (!session) return { ok: false, msg: 'Conversation not found.' }; // started with another candidate's link
  // remembered at once: if the analysis is slow the candidate may go on to booking, and the webhook fills in the rest
  if (!session.conversationId) await deps.db.update(screeningSessions).set({ conversationId: conv.id || id }).where(eq(screeningSessions.id, session.id));
  if (RUNNING.includes(conv.status)) return { ok: true, done: false };
  if (!Object.keys(conv.dataCollection).length && attempt < 12) return { ok: true, done: false };
  return applyConversation(deps, c, session.id, conv);
}

/** The session this conversation was started for: its id was passed to the agent as booking_code. */
async function sessionFor(deps: Deps, applicationId: string | null, conv: VoiceConversation) {
  const blob = JSON.stringify(conv.clientData ?? {});
  const m = /"booking_code"\s*:\s*"([0-9a-f-]{36})"/.exec(blob);
  if (!m) return null;
  const [s] = await deps.db.select().from(screeningSessions).where(eq(screeningSessions.id, m[1]!));
  if (!s || (applicationId && s.applicationId !== applicationId)) return null;
  return s;
}

/** Which organisation a conversation belongs to (to pick the webhook secret to check it with). */
export async function sessionOrgOf(deps: Deps, conv: VoiceConversation): Promise<string | null> {
  return (await sessionFor(deps, null, conv))?.orgId ?? null;
}

/** ElevenLabs' post-call webhook (signature already checked). Returns false when it is not one of ours. */
export async function screeningWebhook(deps: Deps, conv: VoiceConversation): Promise<boolean> {
  const session = await sessionFor(deps, null, conv);
  if (!session) return false;
  const p = await deps.providers(session.orgId);
  if (p.voice && conv.agentId && conv.agentId !== p.voice.agentId) return false;
  const c = await loadApp(deps.db, session.orgId, session.applicationId);
  if (!c || c.app.stage !== 'screening_sent' || session.status === 'completed') return true;
  await applyConversation(deps, c, session.id, conv);
  return true;
}

/** The conversation turn by turn, as stored with the session (empty turns, e.g. tool calls, left out). */
export const turnsOf = (conv: VoiceConversation): TranscriptTurn[] =>
  conv.transcript.filter((t) => t.message.trim()).map((t) => ({ role: t.role, message: t.message.trim(), at: t.at ?? null }));

const val = (dc: Record<string, unknown>, k: string) => dc[k];
const said = (dc: Record<string, unknown>, k: string) => {
  const x = val(dc, k);
  return x === undefined || x === null || x === false ? '' : String(x);
};

/** Saves what the candidate said and moves the application on. Same rules as api/talk-done.js. */
export async function applyConversation(deps: Deps, c: AppContext, sessionId: string, conv: VoiceConversation): Promise<FinishResult> {
  const dc = conv.dataCollection;
  const userTurns = conv.transcript.filter((x) => x.role === 'user' && x.message.trim()).length;
  const orgId = c.app.orgId;
  if (userTurns < c.settings.screening.minCandidateTurns) {
    await deps.db.update(screeningSessions).set({ status: 'ended_early', conversationId: conv.id || null, candidateTurns: userTurns, transcript: turnsOf(conv), durationSecs: conv.durationSecs ?? null, completedAt: deps.now() }).where(eq(screeningSessions.id, sessionId));
    return { ok: true, done: true, completed: false, interested: true };
  }
  const interested = val(dc, 'interested');
  const onsite = val(dc, 'office_ok');
  const travelOk = val(dc, 'travel_ok');
  const saysNo = interested === false || (c.settings.screening.requireOnsite && onsite === false);
  const interest = saysNo ? 'no' : interested === true ? 'yes' : 'unclear';
  const kind = said(dc, 'candidate_status').toLowerCase();
  const shown = ['current_location', 'travel_ok', 'office_ok', 'candidate_status', 'current_ctc', 'expected_ctc', 'joining_date', 'role_answer', 'portfolio', 'callback_time', 'red_flags'];
  const notes = shown
    .filter((k) => dc[k] !== undefined && dc[k] !== null && dc[k] !== '')
    .map((k) => `${k.replace(/_/g, ' ')}: ${String(dc[k])}`)
    .join('\n');
  const summary = [conv.summary, notes].filter(Boolean).join('\n\n').slice(0, 3000);
  const saidProfile: SaidProfile = {
    location: said(dc, 'current_location'),
    candidateStatus: kind.includes('fresh') || kind.includes('student') ? 'Fresher' : kind.includes('work') || kind.includes('employ') ? 'Working' : '',
    currentCtc: said(dc, 'current_ctc'),
    expectedCtc: said(dc, 'expected_ctc'),
    joiningDate: said(dc, 'joining_date'),
    travelOk: travelOk === true ? true : travelOk === false ? false : null,
  };
  const actor = systemActor(orgId);
  await deps.db.transaction(async (tx) => {
    await tx
      .update(screeningSessions)
      .set({ status: 'completed', conversationId: conv.id || null, candidateTurns: userTurns, collected: dc, summary, transcript: turnsOf(conv), durationSecs: conv.durationSecs ?? null, completedAt: deps.now() })
      .where(and(eq(screeningSessions.id, sessionId)));
    await tx
      .update(applications)
      .set({ saidProfile, interest, onsiteOk: onsite === true ? true : onsite === false ? false : null, updatedAt: deps.now() })
      .where(eq(applications.id, c.app.id));
    const reason = onsite === false && c.settings.screening.requireOnsite ? 'Told Tara they will not work on-site' : interested === false ? 'Told Tara they are not interested' : 'Talked to Tara';
    if (saysNo) await moveStageTx(tx, actor, c.app.id, 'declined', reason, { onlyFrom: ['screening_sent'], now: deps.now() });
    else await moveStageTx(tx, actor, c.app.id, 'screening_done', reason, { onlyFrom: ['screening_sent'], now: deps.now() });
    await audit(tx, actor, 'screening.completed', { type: 'application', id: c.app.id }, null, { interest, conversationId: conv.id });
  });
  return { ok: true, done: true, completed: true, interested: !saysNo };
}
