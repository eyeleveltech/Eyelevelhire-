// The same person twice. New applications already join an existing candidate with the same email or phone; what is
// left is someone who applied again with another email and another number (found by the same full name), and records
// whose email or phone was changed by hand later. HR merges them by hand: never automatically.
import { and, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { applications, candidates, type Db, type DbOrTx } from '@eyelevel/db';
import { audit, type Actor } from './audit.ts';
import { badRequest, notFound } from './errors.ts';

/** "  Priya   Raman " -> "priya raman", in SQL. */
const norm = (col: AnyPgColumn) => sql`lower(regexp_replace(trim(${col}), '[[:space:]]+', ' ', 'g'))`;
/** The same rule as fullName(), in SQL: two words or more, five letters or more. */
const FULL = (col: AnyPgColumn) => sql`(length(trim(${col})) >= 5 and trim(${col}) ~ '[[:space:]]')`;
/** Only full names (two words or more) count: "Priya" alone matches too many people. */
const fullName = (name: string) => {
  const n = name.trim().toLowerCase().replace(/\s+/g, ' ');
  return n.split(' ').length >= 2 && n.length >= 5 ? n : null;
};

export type MatchedOn = 'email' | 'phone' | 'name';

export interface DuplicateCandidate {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  matchedOn: MatchedOn[];
  applications: { id: string; roleApplied: string; stage: string; receivedAt: Date }[];
}

function sameAs(c: { email: string | null; phone: string | null; name: string }): SQL | undefined {
  const name = fullName(c.name);
  return or(c.email ? eq(candidates.email, c.email) : undefined, c.phone ? eq(candidates.phone, c.phone) : undefined, name ? sql`${norm(candidates.name)} = ${name}` : undefined);
}

/** Other candidates who may be this person, with their applications. */
export async function findDuplicates(db: DbOrTx, orgId: string, candidateId: string): Promise<DuplicateCandidate[]> {
  const [c] = await db.select().from(candidates).where(and(eq(candidates.id, candidateId), eq(candidates.orgId, orgId)));
  if (!c) return [];
  const match = sameAs(c);
  if (!match) return [];
  const others = await db
    .select()
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), ne(candidates.id, c.id), match))
    .limit(10);
  if (!others.length) return [];
  const apps = await db
    .select({ id: applications.id, candidateId: applications.candidateId, roleApplied: applications.roleApplied, stage: applications.stage, receivedAt: applications.receivedAt })
    .from(applications)
    .where(inArray(applications.candidateId, others.map((o) => o.id)));
  const name = fullName(c.name);
  return others.map((o) => ({
    id: o.id,
    name: o.name,
    email: o.email,
    phone: o.phone,
    city: o.city,
    matchedOn: [
      ...(c.email && o.email === c.email ? (['email'] as const) : []),
      ...(c.phone && o.phone === c.phone ? (['phone'] as const) : []),
      ...(name && fullName(o.name) === name ? (['name'] as const) : []),
    ],
    applications: apps.filter((a) => a.candidateId === o.id).map(({ candidateId: _c, ...a }) => a),
  }));
}

/**
 * For a page of the candidates list: which of these candidates may be the same person as another record. One query
 * for the page, not one per row.
 */
export async function possibleDuplicates(db: DbOrTx, orgId: string, candidateIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(candidateIds)];
  if (!ids.length) return new Set();
  const o = alias(candidates, 'o');
  const rows = await db
    .selectDistinct({ id: candidates.id })
    .from(candidates)
    .innerJoin(
      o,
      and(
        eq(o.orgId, candidates.orgId),
        ne(o.id, candidates.id),
        or(eq(o.email, candidates.email), eq(o.phone, candidates.phone), and(sql`${norm(o.name)} = ${norm(candidates.name)}`, FULL(candidates.name))),
      ),
    )
    .where(and(eq(candidates.orgId, orgId), inArray(candidates.id, ids)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Merges `fromId` into `keepId`: its applications move over, empty contact details are filled from it, and the
 * other record is removed. The history, notes and files stay with each application.
 */
export async function mergeCandidates(db: Db, actor: Actor, keepId: string, fromId: string): Promise<{ moved: number }> {
  if (keepId === fromId) throw badRequest('Choose two different candidates.');
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(candidates)
      .where(and(eq(candidates.orgId, actor.orgId), inArray(candidates.id, [keepId, fromId])))
      .for('update');
    const keep = rows.find((r) => r.id === keepId);
    const from = rows.find((r) => r.id === fromId);
    if (!keep || !from) throw notFound('Candidate not found');
    const moved = await tx.update(applications).set({ candidateId: keep.id, updatedAt: new Date() }).where(eq(applications.candidateId, from.id)).returning({ id: applications.id });
    const filled = {
      name: keep.name.trim() || from.name,
      email: keep.email ?? from.email,
      phone: keep.phone ?? from.phone,
      city: keep.city ?? from.city,
    };
    await tx.delete(candidates).where(eq(candidates.id, from.id));
    await tx.update(candidates).set({ ...filled, updatedAt: new Date() }).where(eq(candidates.id, keep.id));
    await audit(tx, actor, 'candidate.merged', { type: 'candidate', id: keep.id }, { merged: from, applications: moved.map((m) => m.id) }, filled);
    return { moved: moved.length };
  });
}
