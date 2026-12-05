// Normalising contact details, and finding repeat applicants (same email OR same phone),
// ported from recomputeDuplicates() in lib/applications.js.

export function normalizeEmail(email: unknown): string {
  const e = String(email ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : '';
}

/** The last 10 digits (an Indian mobile number without +91 / 0), or '' when there are fewer. */
export function normalizePhone(phone: unknown): string {
  const d = String(phone ?? '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}

export interface ContactRow {
  id: string;
  email: string | null;
  phone: string | null;
  receivedAt: Date;
}

/**
 * Groups rows that share an email or a phone, directly or through a chain
 * (A shares an email with B, B shares a phone with C: all three are one person).
 * Each group is sorted oldest first. Rows with no match are left out.
 */
export function duplicateGroups(rows: ContactRow[]): ContactRow[][] {
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const seen = new Map<string, number>();
  rows.forEach((r, i) => {
    const keys: string[] = [];
    const em = normalizeEmail(r.email);
    const ph = normalizePhone(r.phone);
    if (em) keys.push(`e:${em}`);
    if (ph) keys.push(`p:${ph}`);
    for (const k of keys) {
      const j = seen.get(k);
      if (j === undefined) seen.set(k, i);
      else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, ContactRow[]>();
  rows.forEach((r, i) => {
    const k = find(i);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  });
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || a.id.localeCompare(b.id)));
}
