// "Send again" from a candidate's page in the admin panel. Each resend gets its own idempotency key, so it is one
// deliberate extra email (and WhatsApp message, when WhatsApp is connected); the automations' own messages are unaffected.
import { localDate, waBring } from '@eyelevel/core';
import type { Actor } from './audit.ts';
import { audit } from './audit.ts';
import { candidateEmail, candidateEmailParts, candidatePhone, loadApp, mintLink, screeningOn, venueLine } from './context.ts';
import { badRequest, notFound } from './errors.ts';
import { sendEmail, type SendOutcome } from './mail.ts';
import type { Deps } from './providers.ts';
import { screeningDeadline } from './screening.ts';
import { linkCode, sendWhatsApp, type WaOutcome } from './whatsapp.ts';

export type ResendKind = 'screening_link' | 'invitation' | 'confirmation';

export interface ResendResult {
  /** none = the candidate has no email address. */
  email: SendOutcome | 'none';
  whatsapp: WaOutcome;
}

export async function resendEmail(deps: Deps, actor: Actor, applicationId: string, kind: ResendKind): Promise<ResendResult> {
  const c = await loadApp(deps.db, actor.orgId, applicationId);
  if (!c) throw notFound('Application not found');
  const to = candidateEmail(c);
  const phone = candidatePhone(c);
  if (!to && !phone) throw badRequest('This candidate has no email address or phone number.');
  const stamp = deps.now().getTime();
  const tz = c.settings.company.timezone;
  const base = { orgId: actor.orgId, applicationId: c.app.id };
  let email: SendOutcome | 'none' = 'none';
  let whatsapp: WaOutcome;
  if (kind === 'screening_link') {
    if (c.app.stage !== 'screening_sent' || !screeningOn(c)) throw badRequest('The Tara link can be sent again only while the candidate is in "Tara link sent". To start over, move them back to Shortlisted.');
    const link = await mintLink(deps.db, deps.config.appUrl, actor.orgId, c.app.id, deps.now());
    const p = candidateEmailParts(c, { link });
    const until = localDate(screeningDeadline(c), tz);
    const key = `screening_link:${c.app.id}:manual:${stamp}`;
    if (to) email = await sendEmail(deps, { ...base, key: 'screening_link', idempotencyKey: key, to, vars: { ...p.vars, until }, data: p.data });
    whatsapp = await sendWhatsApp(deps, { ...base, key: 'screening_link', idempotencyKey: key, to: phone, group: 'screeningLink', params: [p.vars.first_name, p.vars.role, until], button: linkCode(link) });
  } else if (kind === 'invitation') {
    if (!['shortlisted', 'screening_sent', 'screening_done'].includes(c.app.stage) || c.booking) throw badRequest('The booking invitation is for candidates who have not booked yet.');
    const link = await mintLink(deps.db, deps.config.appUrl, actor.orgId, c.app.id, deps.now());
    const p = candidateEmailParts(c, { link });
    const key = `invitation:${c.app.id}:manual:${stamp}`;
    if (to) email = await sendEmail(deps, { ...base, key: 'invitation', idempotencyKey: key, to, vars: { ...p.vars, screened: c.app.stage === 'screening_done' }, data: p.data });
    whatsapp = await sendWhatsApp(deps, { ...base, key: 'interview_invite', idempotencyKey: key, to: phone, group: 'booking', params: [p.vars.first_name, p.vars.role, waBring(c.app.bringLaptop)], button: linkCode(link) });
  } else {
    if (!c.booking) throw badRequest('There is no booked interview to confirm.');
    const link = await mintLink(deps.db, deps.config.appUrl, actor.orgId, c.app.id, deps.now());
    const p = candidateEmailParts(c, { link });
    const key = `confirmation:${c.booking.id}:manual:${stamp}`;
    if (to) email = await sendEmail(deps, { ...base, key: 'confirmation', idempotencyKey: key, to, vars: p.vars, data: p.data });
    whatsapp = await sendWhatsApp(deps, { ...base, key: 'interview_confirmed', idempotencyKey: key, to: phone, group: 'booking', params: [p.vars.first_name, p.vars.role, p.vars.day, `${p.vars.time} ${p.vars.tz}`.trim(), venueLine(c), waBring(c.app.bringLaptop)], button: linkCode(link) });
  }
  await audit(deps.db, actor, 'email.resent', { type: 'application', id: c.app.id }, null, { kind, outcome: email, whatsapp });
  return { email, whatsapp };
}

/** One line for the admin's toast. */
export function resendMessage(r: ResendResult): { ok: boolean; message: string } {
  const emailPart = r.email === 'sent' || r.email === 'duplicate' ? 'Email sent' : r.email === 'skipped' ? 'Emails are switched off (Settings > Automation), so no email was sent' : 'No email address';
  const waPart = r.whatsapp === 'sent' ? 'WhatsApp sent' : r.whatsapp === 'failed' ? 'WhatsApp failed (see Activity > Emails & WhatsApp)' : r.whatsapp === 'skipped' ? 'WhatsApp skipped' : '';
  const ok = r.email === 'sent' || r.email === 'duplicate' || r.whatsapp === 'sent';
  return { ok, message: `${[emailPart, waPart].filter(Boolean).join('. ')}.` };
}
