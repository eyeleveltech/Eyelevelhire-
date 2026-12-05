import { auditLog, type DbOrTx } from '@eyelevel/db';

export interface Actor {
  orgId: string;
  userId: string | null; // null = the system
  ip?: string | null;
}

/** Every change made through the API is recorded: who, what, before, after. */
export async function audit(
  db: DbOrTx,
  actor: Actor,
  action: string,
  entity: { type: string; id: string },
  before: unknown = null,
  after: unknown = null,
): Promise<void> {
  await db.insert(auditLog).values({
    orgId: actor.orgId,
    actorUserId: actor.userId,
    action,
    entityType: entity.type,
    entityId: entity.id,
    before: before ?? null,
    after: after ?? null,
    ip: actor.ip ?? null,
  });
}
