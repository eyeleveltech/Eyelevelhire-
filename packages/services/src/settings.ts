import { and, eq } from 'drizzle-orm';
import { SETTINGS_SECTIONS, settingsSchemas, withDefaults, type OrgSettings, type SettingsSection } from '@eyelevel/core';
import { orgSettings, type DbOrTx } from '@eyelevel/db';
import { audit, type Actor } from './audit.ts';

export async function getSettings(db: DbOrTx, orgId: string): Promise<OrgSettings> {
  const rows = await db.select().from(orgSettings).where(eq(orgSettings.orgId, orgId));
  const stored = new Map(rows.map((r) => [r.section, r.value]));
  return Object.fromEntries(SETTINGS_SECTIONS.map((s) => [s, withDefaults(s, stored.get(s))])) as unknown as OrgSettings;
}

export async function getSection<S extends SettingsSection>(db: DbOrTx, orgId: string, section: S): Promise<OrgSettings[S]> {
  const rows = await db
    .select()
    .from(orgSettings)
    .where(and(eq(orgSettings.orgId, orgId), eq(orgSettings.section, section)));
  return withDefaults(section, rows[0]?.value);
}

/**
 * Validates the whole section (unknown keys are dropped), saves it, and records the change. Keys the input lacks
 * (a page opened before a setting was added) keep their defaults instead of failing the save.
 */
export async function putSection<S extends SettingsSection>(db: DbOrTx, actor: Actor, section: S, input: unknown): Promise<OrgSettings[S]> {
  const value = settingsSchemas[section].parse(withDefaults(section, input)) as OrgSettings[S];
  const before = await getSection(db, actor.orgId, section);
  await db
    .insert(orgSettings)
    .values({ orgId: actor.orgId, section, value, updatedBy: actor.userId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [orgSettings.orgId, orgSettings.section],
      set: { value, updatedBy: actor.userId, updatedAt: new Date() },
    });
  await audit(db, actor, 'settings.updated', { type: 'settings', id: section }, before, value);
  return value;
}
