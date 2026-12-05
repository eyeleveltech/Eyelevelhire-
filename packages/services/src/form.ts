// Applications posted straight from the company website's apply form (theeyelevelstudio.com/apply).
// The form sends multipart data: `payload` (JSON, the fields below) and `resume` (the CV file). The application is
// created at once from the typed fields, so names and phone numbers are exact; the worker then scores it with AI
// from those details and the CV text (application.created -> scoreApplication), like an application added by hand.
import { createHash } from 'node:crypto';
import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { applications, candidates, documents, notes, type ExtractedProfile } from '@eyelevel/db';
import { createApplicationTx } from './applications.ts';
import { systemActor } from './context.ts';
import { cvText, READABLE_CV } from './cvtext.ts';
import type { Deps } from './providers.ts';

const s = (max: number) => z.string().trim().max(max).optional().default('');

export const websiteFormPayload = z
  .object({
    firstName: s(100),
    lastName: s(100),
    email: z.string().trim().max(200).optional().default(''),
    phone: s(40),
    street: s(300),
    city: s(100),
    state: s(100),
    zipCode: s(20),
    country: s(100),
    currentSalary: s(100),
    currentJobTitle: s(150),
    expectedSalary: s(100),
    noticePeriod: s(100),
    employeeName: s(150), // referral: the employee who referred the candidate
    employeeCode: s(50),
    employeeEmail: s(200),
    position: s(200),
    isFresher: z.boolean().optional().default(false),
    education: z.array(z.object({ degree: s(200), institution: s(200), year: s(20) })).max(10).optional().default([]),
    experience: z.array(z.object({ company: s(200), title: s(200), duration: s(100) })).max(20).optional().default([]),
    socialLinks: z.array(z.object({ platform: s(50), label: s(50), url: s(500) })).max(10).optional().default([]),
    linkedIn: s(500),
  })
  .refine((p) => p.firstName || p.lastName, { message: 'Name is required', path: ['firstName'] })
  .refine((p) => !p.email || z.string().email().safeParse(p.email).success, { message: 'Email is not valid', path: ['email'] })
  .refine((p) => p.email || p.phone, { message: 'An email address or a phone number is required', path: ['email'] });

export type WebsiteFormPayload = z.infer<typeof websiteFormPayload>;

export interface UploadedFile {
  filename: string;
  mimeType: string;
  data: Buffer;
}

/** CV types the form accepts (.pdf,.doc,.docx,.odt,.rtf) plus .txt; checked by content, not only by name. */
export const FORM_CV_NAME = /\.(pdf|docx?|odt|rtf|txt)$/i;
export function looksLikeCv(f: UploadedFile): boolean {
  if (!FORM_CV_NAME.test(f.filename) || f.data.length < 16) return false;
  const head = f.data.subarray(0, 8);
  const ext = f.filename.toLowerCase().split('.').pop();
  if (ext === 'pdf') return head.subarray(0, 5).toString('latin1') === '%PDF-';
  if (ext === 'docx' || ext === 'odt') return head[0] === 0x50 && head[1] === 0x4b; // zip
  if (ext === 'doc') return head.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])); // OLE
  if (ext === 'rtf') return head.subarray(0, 5).toString('latin1') === '{\\rtf';
  return !f.data.subarray(0, 4096).includes(0); // txt: no binary bytes
}

const safeName = (x: string) => x.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80) || 'cv';
const join = (xs: string[], sep = '; ') => xs.filter(Boolean).join(sep);

export function profileFromForm(p: WebsiteFormPayload): ExtractedProfile {
  const firstJob = p.experience[0];
  const topEdu = p.education[0];
  return {
    totalExperienceYears: p.isFresher ? '0 (fresher)' : '',
    currentCompany: firstJob?.company ?? '',
    currentDesignation: p.currentJobTitle || firstJob?.title || '',
    highestEducation: topEdu?.degree ?? '',
    institution: topEdu?.institution ?? '',
    graduationYear: topEdu?.year ?? '',
    keySkills: '',
    currentCtc: p.currentSalary,
    expectedCtc: p.expectedSalary,
    noticePeriod: p.noticePeriod,
    portfolioLinks: join([p.linkedIn, ...p.socialLinks.map((l) => l.url)].filter((u, i, a) => u && a.indexOf(u) === i), ' '),
    experience: p.isFresher ? 'Fresher' : join(p.experience.map((e) => `${e.title} at ${e.company} (${e.duration})`)),
    education: join(p.education.map((e) => `${e.degree}, ${e.institution} (${e.year})`)),
  };
}

/** Everything the candidate typed, kept as a note on the application (the profile holds only the main fields). */
export function formNote(p: WebsiteFormPayload): string {
  const lines = [
    'Application form on the website',
    `Position: ${p.position || 'General Application'}`,
    `Address: ${join([p.street, p.city, p.state, p.zipCode, p.country], ', ')}`,
    p.currentJobTitle ? `Current job title: ${p.currentJobTitle}` : '',
    `Current salary: ${p.currentSalary || '-'} | Expected: ${p.expectedSalary || '-'} | Notice period: ${p.noticePeriod || '-'}`,
    p.isFresher ? 'Fresher (no experience yet)' : '',
    ...p.experience.map((e) => `Experience: ${e.title} at ${e.company} (${e.duration})`),
    ...p.education.map((e) => `Education: ${e.degree}, ${e.institution} (${e.year})`),
    ...p.socialLinks.map((l) => `${l.label || l.platform}: ${l.url}`),
    p.employeeName || p.employeeCode || p.employeeEmail ? `Referred by: ${join([p.employeeName, p.employeeCode, p.employeeEmail], ', ')}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

export type FormResult = { id: string; duplicate: false } | { id: null; duplicate: true };

/**
 * Creates the application from a website form submission. A repeat of the very same submission (double click,
 * retry) is recognised by a fingerprint and not added twice.
 */
export async function receiveWebsiteApplication(deps: Deps, orgId: string, p: WebsiteFormPayload, resume: UploadedFile | null): Promise<FormResult> {
  const { db } = deps;
  const name = join([p.firstName, p.lastName], ' ');
  const position = p.position || 'General Application';
  const fileSha = resume ? createHash('sha256').update(resume.data).digest('hex') : '';
  const fingerprint = createHash('sha256').update([p.email.toLowerCase(), p.phone.replace(/\D/g, ''), position.toLowerCase(), fileSha].join('|')).digest('hex');
  const externalRef = `form:${fingerprint.slice(0, 40)}`;

  // The same application already came in through the inbox (n8n's notification email was read before n8n's direct
  // forward arrived): keep the one we have instead of adding a second.
  if (p.email) {
    const since = new Date(deps.now().getTime() - 86_400_000);
    const [viaEmail] = await db
      .select({ id: applications.id })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(
        and(
          eq(applications.orgId, orgId),
          eq(applications.source, 'website_form'),
          gte(applications.receivedAt, since),
          sql`lower(${candidates.email}) = ${p.email.toLowerCase()}`,
          sql`${applications.externalRef} not like 'form:%'`,
        ),
      )
      .limit(1);
    if (viaEmail) return { id: null, duplicate: true };
  }

  // the CV is stored before the transaction (named by content, so a retry writes the same file)
  let doc: { filename: string; mimeType: string; sizeBytes: number; storageKey: string; sha256: string; extractedText: string } | null = null;
  if (resume) {
    const key = `${orgId}/cv/${fileSha.slice(0, 32)}-${safeName(resume.filename)}`;
    await deps.storage.put(key, resume.data);
    const text = READABLE_CV.test(resume.filename) ? await cvText(resume.filename, resume.data).catch(() => '') : '';
    doc = { filename: resume.filename.slice(0, 200), mimeType: resume.mimeType.slice(0, 100), sizeBytes: resume.data.length, storageKey: key, sha256: fileSha, extractedText: text };
  }

  try {
    const id = await db.transaction(async (tx) => {
      const actor = systemActor(orgId);
      const applicationId = await createApplicationTx(tx, actor, {
        name,
        email: p.email || null,
        phone: p.phone || null,
        city: p.city || null,
        roleApplied: position,
        source: 'website_form',
        receivedAt: deps.now(),
        externalRef,
        profile: profileFromForm(p),
      });
      if (doc) await tx.insert(documents).values({ ...doc, orgId, applicationId });
      await tx.insert(notes).values({ orgId, applicationId, authorUserId: null, body: formNote(p) });
      return applicationId;
    });
    return { id, duplicate: false };
  } catch (err) {
    const pgCode = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
    if (pgCode === '23505') return { id: null, duplicate: true };
    throw err;
  }
}
