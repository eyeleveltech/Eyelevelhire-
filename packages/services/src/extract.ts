// Reading an application with Claude: pull out the candidate's details and score the fit (ported from lib/extract.js).
// The instructions are an editable, versioned prompt (Settings > AI); the open jobs are added to it at run time,
// so editing a job changes what the AI scores against. Proceed/Hold/Reject is then decided in code (core/scoring).
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { decide, mustHavesMet, zonedParts, zonedToUtc, type Recommendation } from '@eyelevel/core';
import { aiEvaluations, aiPromptVersions, positions, skippedMessages, type DbOrTx, type ExtractedProfile } from '@eyelevel/db';
import { costMicroUsd } from './anthropic.ts';
import { audit, type Actor } from './audit.ts';
import type { Ai } from './providers.ts';
import { getSettings } from './settings.ts';

export const FIELDS: Record<string, string> = {
  name: '',
  phone: 'E.164 if possible, else as written',
  email: '',
  role_applied: 'the role exactly as the candidate applied for, max 6 words, no commentary',
  city: 'the city they live in, as stated',
  total_experience_years: 'number or ""',
  current_company: '',
  current_designation: '',
  highest_education: 'degree + specialisation',
  institution: '',
  graduation_year: '',
  key_skills: 'comma separated, max 10',
  current_ctc: '',
  expected_ctc: '',
  notice_period: '',
  portfolio_links: 'portfolio, LinkedIn, Behance, GitHub, comma separated',
  fit_score: 'integer 1-10 for how well they fit the role (see scoring)',
  must_haves_met: 'true or false: does the application show the must-have for this role (see the open roles)',
  must_have_note: 'if false, what is missing, short. Else ""',
  why: 'ONE short sentence on why the score is what it is',
  strengths: 'max 3, short, semicolon separated',
  gaps: 'max 3, short, semicolon separated',
  is_application: 'true/false. false for spam, vendor pitches, newsletters, non-job form submissions',
};

export const DEFAULT_PROMPT = `You extract candidate data from job applications sent to {{company_name}}, a Chennai marketing agency. Use only what is in the email and CV. Never invent. Leave a field as an empty string when it is not stated. Then score fit against the matching role below. Return ONE JSON object and nothing else.

SCORING (integer 1-10, be consistent):
9-10: exceptional, proven work that directly matches the role. 7-8: good fit, relevant skills and visible proof of work. 5-6: partial fit, some relevant skills but thin proof. 1-4: weak or unrelated.
Internship roles: judge on skills, projects and portfolio, not years of experience.
Do NOT lower the score because of the candidate's city or because they live outside Chennai. Do not lower it because of expected pay either.

MUST-HAVES: each open role below may list a must-have. Set must_haves_met=false when the application does not show it, and say what is missing in must_have_note. For a role without a must-have, or when no role matches, must_haves_met = true.

Open roles:
{{open_roles}}`;

export async function activePrompt(db: DbOrTx, orgId: string): Promise<{ id: string | null; version: number; systemPrompt: string }> {
  const [row] = await db
    .select()
    .from(aiPromptVersions)
    .where(and(eq(aiPromptVersions.orgId, orgId), eq(aiPromptVersions.active, true)))
    .limit(1);
  return row ? { id: row.id, version: row.version, systemPrompt: row.systemPrompt } : { id: null, version: 0, systemPrompt: DEFAULT_PROMPT };
}

/** Saves a new prompt version and makes it the one in use. */
export async function savePrompt(db: DbOrTx, actor: Actor, systemPrompt: string): Promise<number> {
  const [last] = await db.select({ v: aiPromptVersions.version }).from(aiPromptVersions).where(eq(aiPromptVersions.orgId, actor.orgId)).orderBy(desc(aiPromptVersions.version)).limit(1);
  const version = (last?.v ?? 0) + 1;
  await db.update(aiPromptVersions).set({ active: false }).where(eq(aiPromptVersions.orgId, actor.orgId));
  const [row] = await db.insert(aiPromptVersions).values({ orgId: actor.orgId, version, systemPrompt, active: true, createdBy: actor.userId }).returning({ id: aiPromptVersions.id });
  await audit(db, actor, 'ai_prompt.saved', { type: 'ai_prompt', id: row!.id }, null, { version });
  return version;
}

export async function activatePrompt(db: DbOrTx, actor: Actor, id: string): Promise<boolean> {
  const [row] = await db.select().from(aiPromptVersions).where(and(eq(aiPromptVersions.orgId, actor.orgId), eq(aiPromptVersions.id, id)));
  if (!row) return false;
  await db.update(aiPromptVersions).set({ active: false }).where(eq(aiPromptVersions.orgId, actor.orgId));
  await db.update(aiPromptVersions).set({ active: true }).where(eq(aiPromptVersions.id, id));
  await audit(db, actor, 'ai_prompt.activated', { type: 'ai_prompt', id }, null, { version: row.version });
  return true;
}

export async function openRolesText(db: DbOrTx, orgId: string): Promise<string> {
  const open = await db
    .select()
    .from(positions)
    .where(and(eq(positions.orgId, orgId), eq(positions.status, 'open')))
    .orderBy(positions.title);
  if (!open.length) return '(no open roles listed)';
  return open
    .map((p) =>
      [
        `### ${p.title}`,
        p.mustHaves ? `Must-have: ${p.mustHaves}` : 'Must-have: none',
        p.experience && `Experience: ${p.experience}`,
        p.description,
        // the job post's own lists, so the score follows what the job actually asks for
        p.requirements.length && `Requirements:\n${p.requirements.map((x) => `- ${x}`).join('\n')}`,
        p.responsibilities.length && `Responsibilities:\n${p.responsibilities.map((x) => `- ${x}`).join('\n')}`,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}

export async function buildSystemPrompt(db: DbOrTx, orgId: string, companyName: string, template?: string): Promise<{ text: string; promptVersionId: string | null }> {
  const p = template !== undefined ? { id: null, systemPrompt: template } : await activePrompt(db, orgId);
  const roles = await openRolesText(db, orgId);
  let text = p.systemPrompt.replace(/\{\{\s*company_name\s*\}\}/g, companyName);
  text = /\{\{\s*open_roles\s*\}\}/.test(text) ? text.replace(/\{\{\s*open_roles\s*\}\}/g, roles) : `${text}\n\nOpen roles:\n${roles}`;
  return { text, promptVersionId: p.id };
}

export interface ApplicationInput {
  from: string;
  subject: string;
  date: string;
  body: string;
  attachmentNames: string[];
  cvText: string;
}

export function userMessage(m: ApplicationInput): string {
  return `Fields to return (key: guidance):\n${JSON.stringify(FIELDS, null, 1)}\n\nEMAIL FROM: ${m.from}\nSUBJECT: ${m.subject}\nDATE: ${m.date}\n\nEMAIL BODY:\n${m.body.slice(0, 12000)}\n\nATTACHMENTS: ${m.attachmentNames.join(', ') || 'none'}\nCV TEXT:\n${m.cvText.slice(0, 15000) || '[no readable CV]'}`;
}

export type Extracted = Record<string, unknown>;

export function parseJsonObject(raw: string): Extracted {
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('The AI did not return JSON');
  const v = JSON.parse(raw.slice(a, b + 1)) as unknown;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('The AI did not return a JSON object');
  return v as Extracted;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

export function profileFrom(x: Extracted): ExtractedProfile {
  return {
    totalExperienceYears: str(x.total_experience_years),
    currentCompany: str(x.current_company),
    currentDesignation: str(x.current_designation),
    highestEducation: str(x.highest_education),
    institution: str(x.institution),
    graduationYear: str(x.graduation_year),
    keySkills: str(x.key_skills),
    currentCtc: str(x.current_ctc),
    expectedCtc: str(x.expected_ctc),
    noticePeriod: str(x.notice_period),
    portfolioLinks: str(x.portfolio_links),
  };
}

export interface Evaluation {
  extracted: Extracted;
  score: number | null;
  mustHavesMet: boolean;
  mustHaveNote: string;
  recommendation: Recommendation | null;
  why: string;
  strengths: string;
  gaps: string;
  model: string;
  promptVersionId: string | null;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  costMicroUsd: number;
}

/** One AI call: extract + score, then the Proceed/Hold/Reject rule. Retries are the task queue's job. */
export async function evaluate(
  db: DbOrTx,
  ai: Ai,
  orgId: string,
  opts: { model: string; companyName: string; proceedAt: number; holdAt: number; cutoff?: number | null; promptOverride?: string },
  input: ApplicationInput,
): Promise<Evaluation> {
  const system = await buildSystemPrompt(db, orgId, opts.companyName, opts.promptOverride);
  const r = await ai.complete({ model: opts.model, system: system.text, user: userMessage(input), maxTokens: 4000 });
  const x = parseJsonObject(r.text);
  const score = Number.isFinite(Number(x.fit_score)) && str(x.fit_score) !== '' ? Math.round(Number(x.fit_score)) : null;
  const d = decide({ ...x, fit_score: x.fit_score }, { proceedAt: opts.cutoff ?? opts.proceedAt, holdAt: Math.min(opts.holdAt, opts.cutoff ?? opts.proceedAt) });
  return {
    extracted: x,
    score,
    mustHavesMet: mustHavesMet(x.must_haves_met),
    mustHaveNote: str(x.must_have_note),
    recommendation: d.recommendation,
    why: d.why,
    strengths: str(x.strengths),
    gaps: str(x.gaps),
    model: opts.model,
    promptVersionId: system.promptVersionId,
    usage: r.usage,
    costMicroUsd: costMicroUsd(opts.model, r.usage),
  };
}

export async function saveEvaluation(db: DbOrTx, orgId: string, applicationId: string, e: Evaluation): Promise<string> {
  const [row] = await db
    .insert(aiEvaluations)
    .values({
      orgId,
      applicationId,
      model: e.model,
      promptVersionId: e.promptVersionId,
      score: e.score,
      mustHavesMet: e.mustHavesMet,
      mustHaveNote: e.mustHaveNote,
      recommendation: e.recommendation,
      why: e.why,
      strengths: e.strengths,
      gaps: e.gaps,
      raw: e.extracted,
      inputTokens: e.usage.input + e.usage.cacheRead + e.usage.cacheWrite,
      outputTokens: e.usage.output,
      costMicroUsd: e.costMicroUsd,
    })
    .returning({ id: aiEvaluations.id });
  return row!.id;
}

/** The first moment of this month in the company's time zone. */
export async function monthStart(db: DbOrTx, orgId: string, now: Date): Promise<Date> {
  const tz = (await getSettings(db, orgId)).company.timezone;
  const p = zonedParts(now, tz);
  return zonedToUtc(p.year, p.month, 1, 0, 0, tz);
}

/** AI spend since the start of this month (company time), in dollars. Includes calls for skipped (non-application) emails. */
export async function monthSpendUsd(db: DbOrTx, orgId: string, now: Date): Promise<number> {
  const start = await monthStart(db, orgId, now);
  const [r] = await db
    .select({ micro: sql<string>`coalesce(sum(${aiEvaluations.costMicroUsd}), 0)` })
    .from(aiEvaluations)
    .where(and(eq(aiEvaluations.orgId, orgId), gte(aiEvaluations.createdAt, start)));
  const [s] = await db
    .select({ micro: sql<string>`coalesce(sum(${skippedMessages.costMicroUsd}), 0)` })
    .from(skippedMessages)
    .where(and(eq(skippedMessages.orgId, orgId), gte(skippedMessages.createdAt, start)));
  return (Number(r?.micro ?? 0) + Number(s?.micro ?? 0)) / 1_000_000;
}

/** Re-applies the rule with other cutoffs (a job can have its own cutoff score). */
export function redecide(e: Evaluation, t: { proceedAt: number; holdAt: number }): Evaluation {
  const d = decide({ fit_score: e.score ?? '', must_haves_met: e.mustHavesMet, must_have_note: e.mustHaveNote, why: e.extracted.why }, { proceedAt: t.proceedAt, holdAt: Math.min(t.holdAt, t.proceedAt) });
  return { ...e, recommendation: d.recommendation, why: d.why };
}
