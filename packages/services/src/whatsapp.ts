// WhatsApp copies of the emails, through Meta's WhatsApp Cloud API. Email stays the main channel: a WhatsApp message
// that fails is logged (the admin panel shows why) but never stops or repeats the automation that sent it.
import { and, eq, lt, or } from 'drizzle-orm';
import { waButtonIsDynamic, waParam, waPhone, waTemplateText, WA_TEMPLATES, type AutomationSettings, type WaTemplateKey } from '@eyelevel/core';
import { messages } from '@eyelevel/db';
import type { Deps, WhatsApp } from './providers.ts';
import { getSettings } from './settings.ts';

const GRAPH = 'https://graph.facebook.com';

/** What Meta's error codes mean, in words an admin can act on. */
const META_HINTS: Record<number, string> = {
  190: 'The WhatsApp access token was refused (expired or wrong). Create a permanent System User token and save it again.',
  10: 'The access token is missing the whatsapp_business_messaging permission.',
  200: 'The access token is missing the whatsapp_business_messaging permission.',
  100: 'Meta refused the request (check the Phone number ID).',
  132000: 'The template has a different number of {{ }} values than the app sends. Create it exactly as shown in Settings > Integrations.',
  132001: 'This template does not exist or is not approved yet in the chosen language. Check its name and language in WhatsApp Manager.',
  132015: 'This template is paused by Meta (low quality). Check WhatsApp Manager.',
  132016: 'This template is disabled by Meta. Check WhatsApp Manager.',
  131026: 'The number is not on WhatsApp, or cannot receive this message.',
  131030: 'The number is not on the allowed list of the test phone number. Add it in the Meta app, or use your real business number.',
  131058: "The connection works. hello_world only goes out from Meta's test numbers; a real business number sends only your own approved templates. Test with one of the el_ templates once Meta approves it.",
  131042: 'Meta could not charge the WhatsApp account. Add a payment method in WhatsApp Manager.',
  133010: 'The business phone number is not registered with the Cloud API yet.',
};

export class WhatsAppError extends Error {
  constructor(
    readonly code: number | null,
    message: string,
  ) {
    super(message);
    this.name = 'WhatsAppError';
  }
}

export class WhatsAppCloud implements WhatsApp {
  constructor(
    private readonly cfg: { phoneNumberId: string; accessToken: string; apiVersion: string },
    readonly language: string,
  ) {}

  private async call<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
    const r = await fetch(`${GRAPH}/${this.cfg.apiVersion}/${path}`, {
      method: init?.method ?? 'GET',
      headers: { Authorization: `Bearer ${this.cfg.accessToken}`, ...(init ? { 'Content-Type': 'application/json' } : {}) },
      body: init ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await r.text();
    let j: { error?: { code?: number; message?: string; error_data?: { details?: string } } } & Record<string, unknown> = {};
    try {
      j = text ? JSON.parse(text) : {};
    } catch {
      /* not JSON */
    }
    if (!r.ok || j.error) {
      const code = j.error?.code ?? null;
      const detail = j.error?.error_data?.details || j.error?.message || text.slice(0, 200) || `HTTP ${r.status}`;
      const hint = code !== null ? META_HINTS[code] : undefined;
      throw new WhatsAppError(code, hint ? `${hint} (Meta ${code}: ${detail})` : `WhatsApp ${r.status}: ${detail}`);
    }
    return j as T;
  }

  async sendTemplate(to: string, name: string, language: string, params: string[], button?: string): Promise<{ id: string }> {
    const components: unknown[] = [];
    if (params.length) components.push({ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) });
    if (button) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: button }] });
    const j = await this.call<{ messages?: { id?: string }[] }>(`${encodeURIComponent(this.cfg.phoneNumberId)}/messages`, {
      method: 'POST',
      body: {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'template',
        template: {
          name,
          language: { code: language },
          ...(components.length ? { components } : {}),
        },
      },
    });
    return { id: j.messages?.[0]?.id ?? '' };
  }

  async check(): Promise<string> {
    const j = await this.call<{ display_phone_number?: string; verified_name?: string }>(`${encodeURIComponent(this.cfg.phoneNumberId)}?fields=display_phone_number,verified_name`);
    return `${j.verified_name ?? 'WhatsApp'} (${j.display_phone_number ?? this.cfg.phoneNumberId})`;
  }
}

/** The template text with its values filled in: what the person reads. Logged as the message's subject. */
export function waPreview(key: WaTemplateKey, params: string[], company: string, appUrl = '', button?: string): string {
  const t = waTemplateText(key, company, appUrl);
  const body = t.body.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1] ?? '');
  const link = t.button ? ` [${t.button.text}: ${t.button.url.replace('{{1}}', button ?? '')}]` : '';
  return `${body.replace(/\s*\n\s*/g, ' ')}${link}`;
}

/** The part of a candidate link after /c/: what the template's button adds to its URL. */
export const linkCode = (link: string) => link.slice(link.lastIndexOf('/') + 1);

export interface WaSendInput {
  orgId: string;
  applicationId?: string | null;
  key: WaTemplateKey;
  /** The email's idempotency key; the WhatsApp message is logged under "wa:<key>". */
  idempotencyKey: string;
  /** Phone number as stored (any format). Nothing is sent without one. */
  to: string | null | undefined;
  params: unknown[];
  /** The {{1}} of the template's URL button: the candidate's link code, or the application id. */
  button?: string;
  /** Which WhatsApp switch in Settings > Automation covers this message. */
  group: keyof AutomationSettings['whatsapp'];
}

/** off = not connected, switched off, or no phone number: nothing logged. */
export type WaOutcome = 'sent' | 'duplicate' | 'skipped' | 'failed' | 'off';

/** Sends one WhatsApp template at most once per key. Never throws: a failure is logged on the message and returned. */
export async function sendWhatsApp(deps: Deps, input: WaSendInput): Promise<WaOutcome> {
  try {
    return await trySend(deps, input);
  } catch (err) {
    deps.log('whatsapp send error', { key: input.key, error: String((err as Error).message ?? err) });
    return 'failed';
  }
}

async function trySend(deps: Deps, input: WaSendInput): Promise<WaOutcome> {
  const { db } = deps;
  const raw = (input.to ?? '').trim();
  if (!raw) return 'off';
  const settings = await getSettings(db, input.orgId);
  if (!settings.automation.whatsapp[input.group]) return 'off';
  const p = await deps.providers(input.orgId);
  if (!p.whatsapp) return 'off';

  const params = input.params.map(waParam);
  const t = WA_TEMPLATES[input.key];
  if (waButtonIsDynamic(input.key) && !input.button) throw new Error(`WhatsApp template ${t.name} needs its button value`);
  const button = waButtonIsDynamic(input.key) ? input.button : undefined;
  const subject = waPreview(input.key, params, settings.company.companyName, deps.config.appUrl, button).slice(0, 1000);
  const base = { orgId: input.orgId, applicationId: input.applicationId ?? null, channel: 'whatsapp', templateKey: input.key, idempotencyKey: `wa:${input.idempotencyKey}`, cc: '', subject };
  const to = waPhone(raw);
  if (!to) {
    await db.insert(messages).values({ ...base, toAddress: raw, status: 'skipped', error: 'Not a valid mobile number for WhatsApp' }).onConflictDoNothing();
    return 'skipped';
  }
  if (!settings.automation.emailsEnabled) {
    await db.insert(messages).values({ ...base, toAddress: to, status: 'skipped', error: 'Messages are switched off (Settings > Automation)' }).onConflictDoNothing();
    return 'skipped';
  }

  // claim the key exactly as sendEmail does: a new row, or a failed / stuck one taken over by one sender
  const fresh = await db.insert(messages).values({ ...base, toAddress: to, status: 'queued' }).onConflictDoNothing().returning({ id: messages.id });
  let id = fresh[0]?.id;
  if (!id) {
    const stuckBefore = new Date(deps.now().getTime() - 15 * 60_000);
    const taken = await db
      .update(messages)
      .set({ status: 'queued', error: null, toAddress: to, subject: base.subject, createdAt: deps.now() })
      .where(
        and(
          eq(messages.orgId, input.orgId),
          eq(messages.idempotencyKey, base.idempotencyKey),
          or(eq(messages.status, 'failed'), and(eq(messages.status, 'queued'), lt(messages.createdAt, stuckBefore))),
        ),
      )
      .returning({ id: messages.id });
    id = taken[0]?.id;
    if (!id) return 'duplicate';
  }

  try {
    let sentParams = params;
    let r: { id: string };
    try {
      r = await p.whatsapp.sendTemplate(to, t.name, p.whatsapp.language, params, button);
    } catch (err) {
      // The template in WhatsApp Manager is an older version with fewer values (e.g. created before "Please bring" was
      // added). Values are only ever added at the end, so the message still goes out without the newest ones.
      const fewer = olderTemplateParams(err);
      if (fewer === null || fewer >= params.length) throw err;
      sentParams = params.slice(0, fewer);
      r = await p.whatsapp.sendTemplate(to, t.name, p.whatsapp.language, sentParams, button);
      deps.log('whatsapp template is an older version', { template: t.name, expected: fewer, sent: params.length });
    }
    const sentSubject = sentParams === params ? base.subject : waPreview(input.key, sentParams, settings.company.companyName, deps.config.appUrl, button).slice(0, 1000);
    await db.update(messages).set({ status: 'sent', providerMessageId: r.id || null, sentAt: deps.now(), error: null, subject: sentSubject }).where(eq(messages.id, id));
    return 'sent';
  } catch (err) {
    await db
      .update(messages)
      .set({ status: 'failed', error: String((err as Error).message ?? err).slice(0, 500) })
      .where(eq(messages.id, id));
    return 'failed';
  }
}

/** Meta 132000 "expected number of params (N)": how many values the approved template has, or null. */
export function olderTemplateParams(err: unknown): number | null {
  if (!(err instanceof WhatsAppError) || err.code !== 132000) return null;
  const m = /expected number of params \((\d+)\)/i.exec(err.message);
  return m ? Number(m[1]) : null;
}

/** Sent, or sent before: the person has the message. */
export const waDelivered = (o: WaOutcome) => o === 'sent' || o === 'duplicate';
