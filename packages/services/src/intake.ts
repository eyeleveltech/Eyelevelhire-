// Reading new applications from the hiring inbox (replaces lib/applications.js ingest + the Sheet):
// Gmail search -> read the email and CV -> Claude extracts and scores -> a new application, assigned and scored.
import { createHash } from 'node:crypto';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { localStamp } from '@eyelevel/core';
import { applications, candidates, documents, inboxConnections, queue, skippedMessages, type DbOrTx } from '@eyelevel/db';
import { createApplicationTx, matchPosition, moveStageTx } from './applications.ts';
import { systemActor } from './context.ts';
import { cvText, READABLE_CV } from './cvtext.ts';
import { evaluate, monthSpendUsd, profileFrom, redecide, saveEvaluation } from './extract.ts';
import { GoogleAuthError } from './google.ts';
import { DEFAULT_GMAIL_QUERY } from './integrations.ts';
import { AiAccountError, type Deps } from './providers.ts';
import { getSettings } from './settings.ts';

export interface IntakeResult {
  found: number;
  todo: number;
  added: number;
  skipped: number;
  remaining: number;
  stoppedBecause?: string;
  errors: string[];
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80) || 'file';

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * The website form's notification email (from tmmnotifyacc) for an application that already arrived directly
 * through POST /v1/hooks/apply. Checked before any AI call, so the duplicate costs nothing.
 */
async function alreadyFromForm(db: DbOrTx, orgId: string, from: string, text: string, date: Date): Promise<boolean> {
  if (!from.toLowerCase().includes('tmmnotifyacc')) return false;
  const emails = [...new Set((text.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()))].filter((e) => !e.includes('tmmnotifyacc') && !e.endsWith('@eyelevelstudio.in')).slice(0, 10);
  if (!emails.length) return false;
  const since = new Date(date.getTime() - 3 * 86_400_000);
  const [hit] = await db
    .select({ id: applications.id })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(and(eq(applications.orgId, orgId), eq(applications.source, 'website_form'), gte(applications.receivedAt, since), inArray(sql`lower(${candidates.email})`, emails)))
    .limit(1);
  return !!hit;
}

/** Queues an email to the owners and admins about something only they can fix. Once a day per kind. */
export async function raiseAlert(db: DbOrTx, orgId: string, kind: string, title: string, message: string, now: Date): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  await queue.enqueue(db, { name: 'alert.admin', orgId, payload: { kind, title, message, day }, dedupeKey: `alert:${orgId}:${kind}:${day}` });
}

export async function runIntake(deps: Deps, orgId: string, opts: { max?: number; budgetMs?: number } = {}): Promise<IntakeResult> {
  const { db } = deps;
  const out: IntakeResult = { found: 0, todo: 0, added: 0, skipped: 0, remaining: 0, errors: [] };
  const started = Date.now();
  const [conn] = await db.select().from(inboxConnections).where(eq(inboxConnections.orgId, orgId));
  const p = await deps.providers(orgId);
  if (!conn || !p.inbox) return { ...out, stoppedBecause: 'Google is not connected' };
  if (!p.ai) return { ...out, stoppedBecause: 'The Anthropic API key is not set' };
  const settings = await getSettings(db, orgId);
  const ai = settings.ai;
  if (ai.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, orgId, deps.now())) >= ai.monthlyBudgetUsd) {
    await raiseAlert(db, orgId, 'ai_budget', 'The monthly AI budget is used up', `New applications are waiting unread because this month's AI spend reached the budget of $${ai.monthlyBudgetUsd}. Raise the budget in Settings > AI, or they will be read next month.`, deps.now());
    return { ...out, stoppedBecause: 'Monthly AI budget reached' };
  }

  const after = conn.earliestDate.replace(/-/g, '/');
  // the first read takes everything since the earliest date; after that only the last week is searched
  const query = `(${conn.searchQuery || DEFAULT_GMAIL_QUERY}) after:${after}${conn.lastPolledAt ? ' newer_than:7d' : ''}`;
  const ids = await p.inbox.search(query, 500);
  out.found = ids.length;
  const known = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const a = await db.select({ r: applications.externalRef }).from(applications).where(and(eq(applications.orgId, orgId), inArray(applications.externalRef, chunk)));
    const s = await db.select({ r: skippedMessages.externalRef }).from(skippedMessages).where(and(eq(skippedMessages.orgId, orgId), inArray(skippedMessages.externalRef, chunk)));
    for (const x of [...a, ...s]) if (x.r) known.add(x.r);
  }
  const todo = ids.filter((id) => !known.has(id)).reverse(); // oldest first, so a backlog is read in order
  out.todo = todo.length;
  const max = opts.max ?? 40;
  const budgetMs = opts.budgetMs ?? 120_000;
  const tz = settings.company.timezone;

  let done = 0;
  for (const id of todo) {
    if (done >= max || Date.now() - started > budgetMs) break;
    done++;
    try {
      const m = await p.inbox.get(id);
      if (await alreadyFromForm(db, orgId, m.from, m.text, m.date)) {
        await db
          .insert(skippedMessages)
          .values({ orgId, externalRef: id, reason: 'Already received directly from the website form', subject: m.subject.slice(0, 300), fromAddress: m.from.slice(0, 200), receivedAt: m.date, costMicroUsd: 0 })
          .onConflictDoNothing();
        out.skipped++;
        continue;
      }
      const cvs = m.attachments.filter((a) => READABLE_CV.test(a.filename));
      const texts = await Promise.all(cvs.map((a) => cvText(a.filename, a.data)));
      const e0 = await evaluate(db, p.ai, orgId, { model: ai.model, companyName: settings.company.companyName, proceedAt: ai.proceedAt, holdAt: ai.holdAt }, {
        from: m.from,
        subject: m.subject,
        date: localStamp(m.date, tz),
        body: m.text,
        attachmentNames: m.attachments.map((a) => a.filename),
        cvText: texts.filter(Boolean).join('\n\n'),
      });
      const x = e0.extracted;
      const isApplication = !(x.is_application === false || String(x.is_application).toLowerCase() === 'false');
      if (!isApplication || (!str(x.name) && !str(x.email) && !str(x.phone))) {
        await db
          .insert(skippedMessages)
          .values({ orgId, externalRef: id, reason: isApplication ? 'No name or contact details found' : 'Not a job application', subject: m.subject.slice(0, 300), fromAddress: m.from.slice(0, 200), receivedAt: m.date, costMicroUsd: e0.costMicroUsd })
          .onConflictDoNothing();
        out.skipped++;
        continue;
      }
      // files first (outside the transaction); named by content, so a retry writes the same file
      const stored = await Promise.all(
        cvs.map(async (a, i) => {
          const sha = createHash('sha256').update(a.data).digest('hex');
          const key = `${orgId}/cv/${sha.slice(0, 32)}-${safeName(a.filename)}`;
          await deps.storage.put(key, a.data);
          return { filename: a.filename.slice(0, 200), mimeType: a.mimeType, sizeBytes: a.data.length, storageKey: key, sha256: sha, extractedText: texts[i] ?? '' };
        }),
      );
      const actor = systemActor(orgId);
      await db.transaction(async (tx) => {
        const roleApplied = str(x.role_applied);
        const position = await matchPosition(tx, orgId, roleApplied);
        const e = position?.cutoffScore ? redecide(e0, { proceedAt: position.cutoffScore, holdAt: ai.holdAt }) : e0;
        const applicationId = await createApplicationTx(tx, actor, {
          name: str(x.name) || 'Unknown',
          email: str(x.email) || null,
          phone: str(x.phone) || null,
          city: str(x.city) || null,
          roleApplied,
          positionId: position?.id ?? null,
          source: m.from.toLowerCase().includes('tmmnotifyacc') ? 'website_form' : 'email',
          receivedAt: m.date,
          externalRef: id,
          externalThreadId: m.threadId,
          profile: profileFrom(x),
        });
        await saveEvaluation(tx, orgId, applicationId, e);
        if (stored.length) await tx.insert(documents).values(stored.map((d) => ({ ...d, orgId, applicationId })));
        await moveStageTx(tx, actor, applicationId, 'ai_scored', `AI score ${e.score ?? '-'}/10: ${e.recommendation ?? 'no suggestion'}`, { onlyFrom: ['received'], now: deps.now() });
      });
      out.added++;
    } catch (err) {
      if (err instanceof GoogleAuthError) throw err; // no point trying the next one: the worker flags the connection
      if (err instanceof AiAccountError) {
        await raiseAlert(db, orgId, `ai_${err.reason}`, err.reason === 'credit' ? 'New applications cannot be read: AI credit has run out' : 'New applications cannot be read: the AI key was refused', `${err.message} New applications are waiting unread in the mailbox.`, deps.now());
        out.stoppedBecause = err.message;
        break;
      }
      const pgCode = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
      if (pgCode === '23505') continue; // another run took it at the same moment
      const msg = String((err as Error).message ?? err).slice(0, 200);
      out.errors.push(`${id}: ${msg}`);
      // the AI's answer could not be used: park it where an admin sees it (and can retry), so it is not paid for again
      // every poll. Network and server errors are not parked: the next poll simply tries again.
      if (/JSON/i.test(msg)) await db.insert(skippedMessages).values({ orgId, externalRef: id, reason: `Could not be read: ${msg}` }).onConflictDoNothing();
    }
  }
  out.remaining = Math.max(0, todo.length - done);
  await db.update(inboxConnections).set({ lastPolledAt: deps.now() }).where(eq(inboxConnections.id, conn.id));
  // more left: read on in a minute instead of waiting for the next scheduled poll
  if (out.remaining > 0 && !out.stoppedBecause) {
    await queue.enqueue(db, { name: 'intake.poll', orgId, runAt: new Date(deps.now().getTime() + 60_000), dedupeKey: `intake:${orgId}:more:${Math.floor(deps.now().getTime() / 60_000)}` });
  }
  return out;
}
