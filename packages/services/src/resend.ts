// "Send again" from a candidate's page in the admin panel. Each resend gets its own idempotency key, so it is one
// deliberate extra email; the automations' own emails are unaffected.
import { localDate } from '@eyelevel/core';
import type { Actor } from './audit.ts';
import { audit } from './audit.ts';
import { candidateEmail, candidateEmailParts, loadApp, mintLink, screeningOn } from './context.ts';
import { badRequest, notFound } from './errors.ts';
import { sendEmail, type SendOutcome } from './mail.ts';
import type { Deps } from './providers.ts';
import { screeningDeadline } from './screening.ts';

export type ResendKind = 'screening_link' | 'invitation' | 'confirmation';

export async function resendEmail(deps: Deps, actor: Actor, applicationId: string, kind: ResendKind): Promise<SendOutcome> {
  const c = await loadApp(deps.db, actor.orgId, applicationId);
  if (!c) throw notFound('Application not found');
  const to = candidateEmail(c);
  if (!to) throw badRequest('This candidate has no email address.');
  const stamp = deps.now().getTime();
  const tz = c.settings.company.timezone;
  let outcome: SendOutcome;
  if (kind === 'screening_link') {
    if (c.app.stage !== 'screening_sent' || !screeningOn(c)) throw badRequest('The Tara link can be sent again only while the candidate is in "Tara link sent". To start over, move them back to Shortlisted.');
    const link = await mintLink(deps.db, deps.config.appUrl, actor.orgId, c.app.id, deps.now());
    const p = candidateEmailParts(c, { link });
    outcome = await sendEmail(deps, { orgId: actor.orgId, applicationId: c.app.id, key: 'screening_link', idempotencyKey: `screening_link:${c.app.id}:manual:${stamp}`, to, vars: { ...p.vars, until: localDate(screeningDeadline(c), tz) }, data: p.data });
  } else if (kind === 'invitation') {
    if (!['shortlisted', 'screening_sent', 'screening_done'].includes(c.app.stage) || c.booking) throw badRequest('The booking invitation is for candidates who have not booked yet.');
    const link = await mintLink(deps.db, deps.config.appUrl, actor.orgId, c.app.id, deps.now());
    const p = candidateEmailParts(c, { link });
    outcome = await sendEmail(deps, { orgId: actor.orgId, applicationId: c.app.id, key: 'invitation', idempotencyKey: `invitation:${c.app.id}:manual:${stamp}`, to, vars: { ...p.vars, screened: c.app.stage === 'screening_done' }, data: p.data });
  } else {
    if (!c.booking) throw badRequest('There is no booked interview to confirm.');
    const link = await mintLink(deps.db, deps.config.appUrl, actor.orgId, c.app.id, deps.now());
    const p = candidateEmailParts(c, { link });
    outcome = await sendEmail(deps, { orgId: actor.orgId, applicationId: c.app.id, key: 'confirmation', idempotencyKey: `confirmation:${c.booking.id}:manual:${stamp}`, to, vars: p.vars, data: p.data });
  }
  await audit(deps.db, actor, 'email.resent', { type: 'application', id: c.app.id }, null, { kind, outcome });
  return outcome;
}
