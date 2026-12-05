// Login sessions: a random cookie; the database keeps only its hash, so a leaked database cannot log anyone in.
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { hashToken, isRole, newToken, type Role } from '@eyelevel/core';
import { memberships, organizations, sessions, users, type Db } from '@eyelevel/db';

export const SESSION_COOKIE = 'el_session';

export interface AuthContext {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  orgId: string;
  orgName: string;
  role: Role;
  mustChangePassword: boolean;
}

export async function createSession(
  db: Db,
  input: { userId: string; orgId: string; days: number; ip?: string; userAgent?: string },
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken(32);
  const expiresAt = new Date(Date.now() + input.days * 86_400_000);
  await db.insert(sessions).values({
    id: hashToken(token),
    userId: input.userId,
    orgId: input.orgId,
    expiresAt,
    ip: input.ip ?? null,
    userAgent: (input.userAgent ?? '').slice(0, 300) || null,
  });
  return { token, expiresAt };
}

export async function lookupSession(db: Db, token: string | undefined): Promise<AuthContext | null> {
  if (!token || token.length > 200) return null;
  const id = hashToken(token);
  const rows = await db
    .select({
      sessionId: sessions.id,
      userId: users.id,
      email: users.email,
      name: users.name,
      orgId: organizations.id,
      orgName: organizations.name,
      role: memberships.role,
      mustChangePassword: users.mustChangePassword,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(organizations, eq(organizations.id, sessions.orgId))
    // the membership must still exist: removing someone from the team ends their sessions at once
    .innerJoin(memberships, and(eq(memberships.userId, sessions.userId), eq(memberships.orgId, sessions.orgId)))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date()), isNull(users.disabledAt)))
    .limit(1);
  const r = rows[0];
  if (!r || !isRole(r.role)) return null;
  return r;
}

export async function deleteSession(db: Db, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

/** Signs a user out everywhere (or everywhere except the current session, after a password change). */
export async function deleteUserSessions(db: Db, userId: string, exceptSessionId?: string): Promise<void> {
  await db.delete(sessions).where(and(eq(sessions.userId, userId), exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined));
}
