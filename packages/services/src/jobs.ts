// Jobs on the website, and the AI reading a job description into a job (the website's fields plus what the scoring
// AI and Tara use). The AI only drafts: HR reviews the fields and saves.
import { and, desc, eq } from 'drizzle-orm';
import { websiteJobs, type WebsiteJobs } from '@eyelevel/core';
import { positions, type DbOrTx } from '@eyelevel/db';
import { parseJsonObject } from './extract.ts';
import type { Ai } from './providers.ts';
import { getSettings } from './settings.ts';

/** The open jobs switched on for the website, newest first, in the website's own shape. */
export async function publicJobs(db: DbOrTx, orgId: string): Promise<WebsiteJobs> {
  const rows = await db
    .select()
    .from(positions)
    .where(and(eq(positions.orgId, orgId), eq(positions.status, 'open'), eq(positions.onWebsite, true)))
    .orderBy(desc(positions.publishedAt), positions.title);
  const settings = await getSettings(db, orgId);
  return websiteJobs(
    rows.filter((r) => r.slug).map((r) => ({ ...r, slug: r.slug! })),
    settings.company,
  );
}

export interface JobDraft {
  title: string;
  department: string;
  employmentType: string;
  location: string;
  experience: string;
  summary: string;
  responsibilities: string[];
  requirements: string[];
  qualities: string[];
  whatYouGet: string[];
  benefits: string[];
  description: string;
  mustHaves: string;
  matchKeywords: string[];
  screeningQuestion: string;
}

const DRAFT_FIELDS: Record<keyof JobDraft, string> = {
  title: 'the job title, short, as a candidate would search for it',
  department: 'e.g. "Creative Design", "Content & AI", "Digital Marketing"',
  employmentType: 'e.g. "Full-time · Internship · On-site" (use " · " between parts)',
  location: 'e.g. "Chennai, India"',
  experience: 'e.g. "0–1 years"; "" if not stated',
  summary: 'ONE sentence (max 25 words) for the list of openings: what the person will do',
  responsibilities: 'array, 4-8 items: what the person does day to day',
  requirements: 'array, 3-8 items: skills, tools, experience asked for',
  qualities: 'array, 3-6 items: personal qualities asked for; [] if none',
  whatYouGet: 'array: what the person gains (learning, mentorship, growth); [] if not stated',
  benefits: 'array: perks and benefits stated; [] if none',
  description:
    'a brief for the AI that scores applications, 80-160 words: what the role does, what a strong applicant shows (skills, proof of work), and what would make one weak. Plain text',
  mustHaves: 'the ONE thing an application must show to be considered (e.g. "a portfolio link"); "" if the description asks for nothing essential',
  matchKeywords: 'array, 3-8 short lowercase phrases candidates might write as the role they apply for (e.g. "graphic designer", "designer intern")',
  screeningQuestion: 'ONE spoken question (max 30 words) the voice recruiter asks to check the most important skill for this role',
};

const SYSTEM = `You turn a job description into a job post for {{company}}'s careers page and into the notes its hiring AI works from.
Use only what the description says, tidied into clear, plain English. Do not invent pay, perks, tools or requirements that are not there; leave a field empty ("" or []) instead.
Each list item is one short line without a full stop at the end when it is a fragment, with one when it is a sentence. No emoji, no markdown.
Return ONE JSON object with exactly these keys and nothing else.`;

const strings = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : [])
    .map((x) => String(x ?? '').trim())
    .filter(Boolean)
    .slice(0, max)
    .map((x) => x.slice(0, 300));
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

/** Reads a pasted job description and returns the fields of a job, for HR to review before saving. */
export async function draftJobFromText(ai: Ai, model: string, company: string, description: string): Promise<{ draft: JobDraft; model: string }> {
  const r = await ai.complete({
    model,
    system: SYSTEM.replace('{{company}}', company),
    user: `Keys (key: guidance):\n${JSON.stringify(DRAFT_FIELDS, null, 1)}\n\nJOB DESCRIPTION:\n${description.slice(0, 20_000)}`,
    maxTokens: 3000,
  });
  const x = parseJsonObject(r.text);
  return {
    model: r.model,
    draft: {
      title: text(x.title, 120),
      department: text(x.department, 120),
      employmentType: text(x.employmentType, 120),
      location: text(x.location, 120),
      experience: text(x.experience, 60),
      summary: text(x.summary, 400),
      responsibilities: strings(x.responsibilities, 12),
      requirements: strings(x.requirements, 12),
      qualities: strings(x.qualities, 10),
      whatYouGet: strings(x.whatYouGet, 10),
      benefits: strings(x.benefits, 10),
      description: text(x.description, 5000),
      mustHaves: text(x.mustHaves, 300),
      matchKeywords: strings(x.matchKeywords, 10).map((k) => k.toLowerCase().slice(0, 60)).filter((k) => k.length >= 2),
      screeningQuestion: text(x.screeningQuestion, 400),
    },
  };
}
