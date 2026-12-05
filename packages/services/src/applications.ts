// The rules for applications: which job a "role applied" belongs to, who gets it, and moving between stages.
import { and, asc, eq, or } from 'drizzle-orm';
import { assertTransition, CLOSED_STAGES, normalizeEmail, normalizePhone, type Stage } from '@eyelevel/core';
import {
  applicationStageHistory,
  applications,
  candidates,
  positions,
  queue,
  routingRules,
  type Db,
  type DbOrTx,
  type ExtractedProfile,
} from '@eyelevel/db';
import { audit, type Actor } from './audit.ts';
import { notFound } from './errors.ts';

type PositionRow = typeof positions.$inferSelect;

/** The open job whose title or keywords appear in what the candidate wrote. Longest match wins. */
export async function matchPosition(db: DbOrTx, orgId: string, roleApplied: string): Promise<PositionRow | null> {
  const role = roleApplied.trim().toLowerCase();
  if (!role) return null;
  const open = await db
    .select()
    .from(positions)
    .where(and(eq(positions.orgId, orgId), eq(positions.status, 'open')));
  let best: { p: PositionRow; len: number } | null = null;
  for (const p of open) {
    for (const k of [p.title, ...p.matchKeywords]) {
      const key = k.trim().toLowerCase();
      if (key && role.includes(key) && (!best || key.length > best.len)) best = { p, len: key.length };
    }
  }
  return best?.p ?? null;
}

/** Who gets a new application: the job's owner, else the first routing rule that matches, else the fallback. */
export async function pickOwner(db: DbOrTx, orgId: string, roleApplied: string, position: PositionRow | null): Promise<string | null> {
  if (position?.ownerUserId) return position.ownerUserId;
  const rules = await db.select().from(routingRules).where(eq(routingRules.orgId, orgId)).orderBy(asc(routingRules.priority));
  const role = roleApplied.toLowerCase();
  const hit = rules.find((r) => !r.isFallback && r.keyword && role.includes(r.keyword.toLowerCase()));
  return (hit ?? rules.find((r) => r.isFallback))?.userId ?? null;
}

/** Same email or same phone = the same person. */
export async function findOrCreateCandidate(
  db: DbOrTx,
  orgId: string,
  input: { name: string; email?: string | null; phone?: string | null; city?: string | null },
): Promise<string> {
  const email = normalizeEmail(input.email) || null;
  const phone = normalizePhone(input.phone) || null;
  const match = email || phone
    ? await db
        .select({ id: candidates.id })
        .from(candidates)
        .where(and(eq(candidates.orgId, orgId), or(email ? eq(candidates.email, email) : undefined, phone ? eq(candidates.phone, phone) : undefined)))
        .limit(1)
    : [];
  if (match[0]) return match[0].id;
  const [row] = await db
    .insert(candidates)
    .values({ orgId, name: input.name.trim(), email, phone, city: input.city?.trim() || null })
    .returning({ id: candidates.id });
  return row!.id;
}

export interface NewApplication {
  name: string;
  email?: string | null;
  phone?: string | null;
  city?: string | null;
  roleApplied: string;
  positionId?: string | null;
  source: 'website_form' | 'email' | 'manual' | 'import' | 'test';
  receivedAt?: Date;
  externalRef?: string | null;
  externalThreadId?: string | null;
  profile?: ExtractedProfile;
}

export async function createApplication(db: Db, actor: Actor, input: NewApplication): Promise<string> {
  return db.transaction((tx) => createApplicationTx(tx, actor, input));
}

/** Inside a transaction the caller already holds (intake adds the AI score and the CV in the same one). */
export async function createApplicationTx(tx: DbOrTx, actor: Actor, input: NewApplication): Promise<string> {
  {
    const position = input.positionId
      ? ((await tx.select().from(positions).where(and(eq(positions.id, input.positionId), eq(positions.orgId, actor.orgId))))[0] ?? null)
      : await matchPosition(tx, actor.orgId, input.roleApplied);
    if (input.positionId && !position) throw notFound('Job not found');
    const candidateId = await findOrCreateCandidate(tx, actor.orgId, input);
    const ownerUserId = await pickOwner(tx, actor.orgId, input.roleApplied, position);
    const [app] = await tx
      .insert(applications)
      .values({
        orgId: actor.orgId,
        candidateId,
        positionId: position?.id ?? null,
        roleApplied: input.roleApplied.trim() || position?.title || '',
        source: input.source,
        ownerUserId,
        receivedAt: input.receivedAt ?? new Date(),
        bringLaptop: position?.bringLaptop ?? true,
        externalRef: input.externalRef ?? null,
        externalThreadId: input.externalThreadId ?? null,
        profile: input.profile ?? {},
      })
      .returning({ id: applications.id });
    await tx.insert(applicationStageHistory).values({ orgId: actor.orgId, applicationId: app!.id, fromStage: null, toStage: 'received', actorUserId: actor.userId });
    const { profile: _p, ...logged } = input;
    await audit(tx, actor, 'application.created', { type: 'application', id: app!.id }, null, { ...logged, positionId: position?.id ?? null, ownerUserId });
    // the worker scores it with AI if needed and tells the recruiter; queued in the same transaction so it cannot be lost
    await queue.enqueue(tx, { name: 'application.created', orgId: actor.orgId, payload: { applicationId: app!.id }, dedupeKey: `created:${app!.id}` });
    return app!.id;
  }
}

/**
 * Moves an application to another stage, if the lifecycle allows it. The row is locked for the move, so two
 * recruiters clicking at once cannot both win. Queues `application.stage_changed` for the automations.
 */
export async function moveStage(db: Db, actor: Actor, applicationId: string, to: Stage, reason = ''): Promise<{ from: Stage; to: Stage }> {
  return db.transaction(async (tx) => (await moveStageTx(tx, actor, applicationId, to, reason))!);
}

/**
 * The same, inside the caller's transaction. With `onlyFrom`, the move happens only when the application is still in
 * one of those stages (else null): automations use it so a recruiter's change in the meantime always wins.
 */
export async function moveStageTx(
  tx: DbOrTx,
  actor: Actor,
  applicationId: string,
  to: Stage,
  reason = '',
  opts: { onlyFrom?: Stage[]; now?: Date } = {},
): Promise<{ from: Stage; to: Stage } | null> {
  {
    const [row] = await tx
      .select({ stage: applications.stage })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.orgId, actor.orgId)))
      .for('update');
    if (!row) throw notFound('Application not found');
    const from = row.stage;
    if (opts.onlyFrom && !opts.onlyFrom.includes(from)) return null;
    assertTransition(from, to);
    const now = opts.now ?? new Date();
    await tx.update(applications).set({ stage: to, stageChangedAt: now, updatedAt: now }).where(eq(applications.id, applicationId));
    const [h] = await tx
      .insert(applicationStageHistory)
      .values({ orgId: actor.orgId, applicationId, fromStage: from, toStage: to, actorUserId: actor.userId, reason: reason.trim(), at: now })
      .returning({ id: applicationStageHistory.id });
    await audit(tx, actor, 'application.stage_changed', { type: 'application', id: applicationId }, { stage: from }, { stage: to, reason });
    await queue.enqueue(tx, {
      name: 'application.stage_changed',
      orgId: actor.orgId,
      payload: { applicationId, from, to, closed: CLOSED_STAGES.has(to) },
      dedupeKey: `stage:${h!.id}`,
    });
    return { from, to };
  }
}
