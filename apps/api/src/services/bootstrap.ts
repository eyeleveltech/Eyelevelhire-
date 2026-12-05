// First-time setup: the company, its first owner, and the starting list of jobs (scripts/roles.txt, taken over from the old app).
// Safe to run twice: everything is matched by slug / email / title first.
import { and, eq } from 'drizzle-orm';
import { defaultSettings, SETTINGS_SECTIONS } from '@eyelevel/core';
import { memberships, organizations, orgSettings, positions, routingRules, users, type Db } from '@eyelevel/db';
import { hashPassword } from '../auth/password.ts';

export interface BootstrapInput {
  orgName: string;
  orgSlug: string;
  owner: { email: string; name: string; password: string };
}

export async function bootstrapOrg(db: Db, input: BootstrapInput): Promise<{ orgId: string; ownerUserId: string; created: boolean }> {
  return db.transaction(async (tx) => {
    let created = false;
    let [org] = await tx.select().from(organizations).where(eq(organizations.slug, input.orgSlug));
    if (!org) {
      [org] = await tx.insert(organizations).values({ name: input.orgName, slug: input.orgSlug }).returning();
      created = true;
      const d = defaultSettings();
      await tx.insert(orgSettings).values(SETTINGS_SECTIONS.map((section) => ({ orgId: org!.id, section, value: d[section] })));
    }
    const email = input.owner.email.trim().toLowerCase();
    let [user] = await tx.select().from(users).where(eq(users.email, email));
    if (!user) {
      [user] = await tx.insert(users).values({ email, name: input.owner.name, passwordHash: await hashPassword(input.owner.password) }).returning();
    }
    const [m] = await tx.select().from(memberships).where(and(eq(memberships.orgId, org!.id), eq(memberships.userId, user!.id)));
    if (!m) await tx.insert(memberships).values({ orgId: org!.id, userId: user!.id, role: 'owner', ccOnInterviews: true });
    // the owner gets anything no rule matches, as Akmal did in the Recruiters tab ("(anything else)")
    const [fallback] = await tx.select().from(routingRules).where(and(eq(routingRules.orgId, org!.id), eq(routingRules.isFallback, true)));
    if (!fallback) await tx.insert(routingRules).values({ orgId: org!.id, keyword: '', userId: user!.id, isFallback: true, priority: 1000 });
    return { orgId: org!.id, ownerUserId: user!.id, created };
  });
}

// Ported from ROLE_QUESTIONS in lib/talk.js: the first keyword found in the job title wins.
const ROLE_QUESTIONS: [string, string][] = [
  ['frontend', 'Tell me about one website or app you have built. What did you use to build it?'],
  ['social media', "Which brand's Instagram do you think is doing really well right now, and why?"],
  ['graphic', 'Which design tools do you use most, and have you used any AI image tools?'],
  ['video', 'What editing software do you use, and what kind of videos have you edited most?'],
  ['copy', 'Have you written social media or ad copy before? For which brand or project?'],
  ['creative', 'Tell me about one campaign or brand project you led that you are proud of.'],
];

// Ported from the MUST-HAVES block of the scoring prompt in lib/extract.js.
const MUST_HAVES: [RegExp, string][] = [
  [/developer|frontend|front end|back end|backend/, 'A GitHub profile, live project links, or clearly described real projects.'],
  [/graphic|visuali[sz]er|design/, 'A portfolio link (Behance, Dribbble, Drive, a website or similar).'],
  [/video/, 'A showreel or portfolio link.'],
  [/social media/, 'Samples of social content they managed, or links to the pages or handles.'],
  [/content|copy/, 'Writing samples or links.'],
];

export interface ParsedRole {
  title: string;
  description: string;
  screeningQuestion: string;
  mustHaves: string;
}

/** scripts/roles.txt: each role starts with "### Title", its description follows until the next "### ". */
export function parseRolesTxt(text: string): ParsedRole[] {
  const out: ParsedRole[] = [];
  let cur: { title: string; lines: string[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const lower = cur.title.toLowerCase();
    out.push({
      title: cur.title,
      description: cur.lines.join('\n').trim(),
      screeningQuestion: ROLE_QUESTIONS.find(([k]) => lower.includes(k))?.[1] ?? '',
      mustHaves: MUST_HAVES.find(([re]) => re.test(lower))?.[1] ?? '',
    });
  };
  for (const line of text.split(/\r?\n/)) {
    const m = /^###\s+(.+?)\s*$/.exec(line);
    if (m) {
      flush();
      cur = { title: m[1]!, lines: [] };
    } else if (cur) cur.lines.push(line);
  }
  flush();
  return out;
}

export async function importRoles(db: Db, orgId: string, roles: ParsedRole[]): Promise<{ added: number; skipped: number }> {
  let added = 0;
  let skipped = 0;
  for (const r of roles) {
    const [exists] = await db.select({ id: positions.id }).from(positions).where(and(eq(positions.orgId, orgId), eq(positions.title, r.title)));
    if (exists) {
      skipped++;
      continue;
    }
    await db.insert(positions).values({
      orgId,
      title: r.title,
      description: r.description,
      mustHaves: r.mustHaves,
      screeningQuestion: r.screeningQuestion,
      matchKeywords: [],
      status: 'open',
    });
    added++;
  }
  return { added, skipped };
}
