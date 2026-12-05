// Sending email. Every email is logged in `messages` under an idempotency key ("reminder_1:<application id>"), and the
// unique index on that key is what makes a second send of the same email impossible, even with two workers racing.
import { and, eq, lt, or, sql } from 'drizzle-orm';
import {
  renderEmail,
  TEMPLATES,
  type Brand,
  type EmailData,
  type OrgSettings,
  type RenderedEmail,
  type TemplateContent,
  type TemplateKey,
  type Vars,
} from '@eyelevel/core';
import { emailTemplates, messages, type DbOrTx } from '@eyelevel/db';
import type { Deps } from './providers.ts';
import { getSettings } from './settings.ts';

export function brandOf(settings: OrgSettings, appUrl: string): Brand {
  const c = settings.company;
  return {
    companyName: c.companyName,
    logoUrl: c.logoUrl || `${appUrl.replace(/\/$/, '')}/eyelevel-logo.png`,
    websiteUrl: c.websiteUrl,
    privacyUrl: c.privacyUrl,
    termsUrl: c.termsUrl,
    replyEmail: c.replyContactEmail,
    address: settings.scheduling.location || c.address,
    mapUrl: c.mapUrl,
  };
}

/** The company's edited version of a template, or the built-in default. */
export async function templateContent(db: DbOrTx, orgId: string, key: TemplateKey): Promise<{ content: TemplateContent; customized: boolean; version: number }> {
  const [row] = await db.select().from(emailTemplates).where(and(eq(emailTemplates.orgId, orgId), eq(emailTemplates.key, key)));
  if (!row) return { content: TEMPLATES[key].defaults, customized: false, version: 0 };
  try {
    const stored = JSON.parse(row.body) as Partial<TemplateContent>;
    return { content: { ...TEMPLATES[key].defaults, ...stored, subject: row.subject }, customized: true, version: row.version };
  } catch {
    return { content: TEMPLATES[key].defaults, customized: false, version: 0 };
  }
}

export async function renderFor(deps: Deps, orgId: string, key: TemplateKey, vars: Vars, data: EmailData, content?: TemplateContent): Promise<RenderedEmail> {
  const settings = await getSettings(deps.db, orgId);
  const c = content ?? (await templateContent(deps.db, orgId, key)).content;
  return renderEmail(key, c, vars, data, brandOf(settings, deps.config.appUrl), deps.now());
}

export interface SendInput {
  orgId: string;
  applicationId?: string | null;
  key: TemplateKey;
  idempotencyKey: string;
  to: string;
  cc?: string[];
  vars: Vars;
  data: EmailData;
  /** Send even when emails are switched off (a test email to the admin themself). */
  ignoreSwitch?: boolean;
  content?: TemplateContent;
}

export type SendOutcome = 'sent' | 'duplicate' | 'skipped';

export class NotConnectedError extends Error {
  constructor(what: string) {
    super(`${what} is not connected. Connect it in Settings > Integrations.`);
    this.name = 'NotConnectedError';
  }
}

/**
 * Sends one email at most once per idempotency key. Throws when the send fails, so the task retries (1, 5, 25 min);
 * the message row keeps the last error for the admin panel.
 */
export async function sendEmail(deps: Deps, input: SendInput): Promise<SendOutcome> {
  const { db } = deps;
  const settings = await getSettings(db, input.orgId);
  const to = input.to.trim();
  const cc = (input.cc ?? []).map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== to.toLowerCase());
  const rendered = await renderFor(deps, input.orgId, input.key, input.vars, input.data, input.content);

  if (!to) return 'skipped';
  if (!settings.automation.emailsEnabled && !input.ignoreSwitch) {
    // recorded, so the candidate page and the dashboard show what would have gone out
    await db
      .insert(messages)
      .values({ orgId: input.orgId, applicationId: input.applicationId ?? null, templateKey: input.key, idempotencyKey: input.idempotencyKey, toAddress: to, cc: cc.join(', '), subject: rendered.subject, status: 'skipped', error: 'Emails are switched off (Settings > Automation)' })
      .onConflictDoNothing();
    return 'skipped';
  }

  // claim the key: a new row, or a failed / stuck one taken over by exactly one sender
  const fresh = await db
    .insert(messages)
    .values({ orgId: input.orgId, applicationId: input.applicationId ?? null, templateKey: input.key, idempotencyKey: input.idempotencyKey, toAddress: to, cc: cc.join(', '), subject: rendered.subject, status: 'queued' })
    .onConflictDoNothing()
    .returning({ id: messages.id });
  let id = fresh[0]?.id;
  if (!id) {
    const stuckBefore = new Date(deps.now().getTime() - 15 * 60_000);
    const taken = await db
      .update(messages)
      .set({ status: 'queued', error: null, toAddress: to, subject: rendered.subject, createdAt: deps.now() })
      .where(
        and(
          eq(messages.orgId, input.orgId),
          eq(messages.idempotencyKey, input.idempotencyKey),
          or(eq(messages.status, 'failed'), and(eq(messages.status, 'queued'), lt(messages.createdAt, stuckBefore))),
        ),
      )
      .returning({ id: messages.id });
    id = taken[0]?.id;
    if (!id) return 'duplicate'; // already sent (or being sent right now)
  }

  const p = await deps.providers(input.orgId);
  try {
    if (!p.mailer) throw new NotConnectedError('Google (for sending email)');
    const fromEmail = p.googleEmail ?? settings.company.senderEmail;
    const r = await p.mailer.send({
      fromName: settings.company.senderName,
      fromEmail,
      to,
      cc,
      replyTo: settings.company.replyContactEmail && settings.company.replyContactEmail !== fromEmail ? settings.company.replyContactEmail : undefined,
      ...rendered,
    });
    await db.update(messages).set({ status: 'sent', providerMessageId: r.id, sentAt: deps.now(), error: null }).where(eq(messages.id, id));
    return 'sent';
  } catch (err) {
    await db
      .update(messages)
      .set({ status: 'failed', error: String((err as Error).message ?? err).slice(0, 500) })
      .where(eq(messages.id, id));
    throw err;
  }
}

/** Was this email sent (or deliberately skipped)? */
export async function wasSent(db: DbOrTx, orgId: string, idempotencyKey: string): Promise<boolean> {
  const [row] = await db
    .select({ status: messages.status })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.idempotencyKey, idempotencyKey), sql`${messages.status} in ('sent','skipped')`));
  return !!row;
}
