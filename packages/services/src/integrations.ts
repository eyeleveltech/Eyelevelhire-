// The keys and accounts an admin connects in the admin panel (replaces .env secrets and vps/make_env.py).
// Everything secret is encrypted with MASTER_KEY before it is stored; the API never sends a stored key back.
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { decryptSecret, encryptSecret } from '@eyelevel/core';
import { inboxConnections, integrations, type DbOrTx } from '@eyelevel/db';
import { AnthropicAi } from './anthropic.ts';
import { audit, type Actor } from './audit.ts';
import { ElevenLabsVoice } from './elevenlabs.ts';
import { GoogleClient } from './google.ts';
import { WhatsAppCloud } from './whatsapp.ts';
import type { OrgProviders, ProviderFactory, ServiceConfig } from './providers.ts';
import { getSettings } from './settings.ts';
import type { Db } from '@eyelevel/db';

export const anthropicConfig = z.object({ apiKey: z.string().trim().min(20).max(300) });
export const elevenlabsConfig = z.object({
  apiKey: z.string().trim().min(10).max(300),
  agentId: z.string().trim().min(5).max(120),
  webhookSecret: z.string().trim().max(300).default(''),
});
export const whatsappConfig = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{5,30}$/, 'The Phone number ID is a long number from WhatsApp > API Setup'),
  accessToken: z.string().trim().min(20).max(1000),
  /** The language the templates were approved in. */
  language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'A language code such as en or en_US').default('en'),
  apiVersion: z.string().trim().regex(/^v\d+\.\d+$/, 'Like v23.0').default('v23.0'),
});
export const INTEGRATION_KINDS = { anthropic: anthropicConfig, elevenlabs: elevenlabsConfig, whatsapp: whatsappConfig } as const;
export type IntegrationKind = keyof typeof INTEGRATION_KINDS;
export type IntegrationConfig<K extends IntegrationKind> = z.infer<(typeof INTEGRATION_KINDS)[K]>;

/** The default Gmail search: website-form notifications plus emails with a CV attached (from lib/applications.js). */
export const DEFAULT_GMAIL_QUERY =
  '(from:tmmnotifyacc@gmail.com subject:"New Application") OR (has:attachment -from:eyelevelstudio.in -from:naukri.com subject:(application OR resume OR cv OR job OR applying OR internship OR intern))';

export async function readIntegration<K extends IntegrationKind>(db: DbOrTx, key: Buffer, orgId: string, kind: K): Promise<IntegrationConfig<K> | null> {
  const [row] = await db.select().from(integrations).where(and(eq(integrations.orgId, orgId), eq(integrations.kind, kind)));
  if (!row) return null;
  try {
    return INTEGRATION_KINDS[kind].parse(JSON.parse(decryptSecret(row.configEnc, key))) as IntegrationConfig<K>;
  } catch {
    return null; // stored with another MASTER_KEY: treated as not configured
  }
}

export async function saveIntegration<K extends IntegrationKind>(db: DbOrTx, actor: Actor, key: Buffer, kind: K, input: unknown): Promise<IntegrationConfig<K>> {
  const value = INTEGRATION_KINDS[kind].parse(input) as IntegrationConfig<K>;
  const configEnc = encryptSecret(JSON.stringify(value), key);
  await db
    .insert(integrations)
    .values({ orgId: actor.orgId, kind, configEnc, updatedBy: actor.userId })
    .onConflictDoUpdate({ target: [integrations.orgId, integrations.kind], set: { configEnc, updatedBy: actor.userId, updatedAt: new Date() } });
  await audit(db, actor, 'integration.saved', { type: 'integration', id: kind }, null, { kind }); // never the key itself
  return value;
}

export async function removeIntegration(db: DbOrTx, actor: Actor, kind: IntegrationKind | 'google'): Promise<void> {
  if (kind === 'google') await db.delete(inboxConnections).where(eq(inboxConnections.orgId, actor.orgId));
  else await db.delete(integrations).where(and(eq(integrations.orgId, actor.orgId), eq(integrations.kind, kind)));
  await audit(db, actor, 'integration.removed', { type: 'integration', id: kind });
}

export async function saveGoogleConnection(db: DbOrTx, actor: Actor, key: Buffer, conn: { email: string; refreshToken: string }): Promise<void> {
  const refreshTokenEnc = encryptSecret(conn.refreshToken, key);
  const [existing] = await db.select().from(inboxConnections).where(eq(inboxConnections.orgId, actor.orgId));
  if (existing) {
    // another mailbox: its first read must go back to the "read emails from" date, not only the last week
    const otherMailbox = existing.email.toLowerCase() !== conn.email.toLowerCase();
    await db
      .update(inboxConnections)
      .set({ email: conn.email, refreshTokenEnc, status: 'active', ...(otherMailbox ? { lastPolledAt: null } : {}) })
      .where(eq(inboxConnections.id, existing.id));
  } else {
    await db.insert(inboxConnections).values({ orgId: actor.orgId, email: conn.email, refreshTokenEnc, searchQuery: DEFAULT_GMAIL_QUERY, status: 'active' });
  }
  await audit(db, actor, 'integration.saved', { type: 'integration', id: 'google' }, null, { email: conn.email });
}

/** "sk-ant-...abcd": enough to recognise a key without showing it. */
export const keyHint = (k: string) => (k.length > 8 ? `${k.slice(0, 6)}...${k.slice(-4)}` : '****');

/** Builds the real providers for an org from what is stored. Google clients are kept so their access token is reused. */
export function realProviders(db: Db, config: ServiceConfig): ProviderFactory {
  const googleCache = new Map<string, GoogleClient>();
  return async (orgId: string): Promise<OrgProviders> => {
    const out: OrgProviders = { googleEmail: null, mailer: null, inbox: null, calendar: null, ai: null, voice: null, whatsapp: null };
    const [conn] = await db.select().from(inboxConnections).where(eq(inboxConnections.orgId, orgId));
    if (conn && conn.status === 'active' && config.google) {
      const cacheKey = `${orgId}:${conn.refreshTokenEnc}`;
      let g = googleCache.get(cacheKey);
      if (!g) {
        try {
          const settings = await getSettings(db, orgId);
          g = new GoogleClient(config.google, decryptSecret(conn.refreshTokenEnc, config.masterKey), `${settings.company.companyName} Interviews`, settings.company.timezone);
          googleCache.set(cacheKey, g);
        } catch {
          g = undefined;
        }
      }
      if (g) Object.assign(out, { googleEmail: conn.email, mailer: g, inbox: g, calendar: g });
    }
    const ai = await readIntegration(db, config.masterKey, orgId, 'anthropic');
    if (ai) out.ai = new AnthropicAi(ai.apiKey);
    const voice = await readIntegration(db, config.masterKey, orgId, 'elevenlabs');
    if (voice) out.voice = new ElevenLabsVoice(voice.apiKey, voice.agentId);
    const wa = await readIntegration(db, config.masterKey, orgId, 'whatsapp');
    if (wa) out.whatsapp = new WhatsAppCloud(wa, wa.language);
    return out;
  };
}
