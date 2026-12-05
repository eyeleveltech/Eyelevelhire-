// The Proceed / Hold / Reject rule, ported from lib/extract.js (decided by Akmal, 5 Oct 2026).
// Proceed: score >= proceedAt AND the must-haves are met. Hold: holdAt..proceedAt-1, or >= proceedAt with a
// must-have missing. Reject: below holdAt. City is never used. The cutoffs are now settings (defaults 7 and 5).

export type Recommendation = 'proceed' | 'hold' | 'reject';

export interface ScoreThresholds {
  proceedAt: number;
  holdAt: number;
}

export const DEFAULT_THRESHOLDS: ScoreThresholds = { proceedAt: 7, holdAt: 5 };

export interface ScoreInput {
  fit_score: unknown;
  must_haves_met?: unknown;
  must_have_note?: unknown;
  why?: unknown;
}

export interface Decision {
  recommendation: Recommendation | null;
  why: string;
}

export function mustHavesMet(v: unknown): boolean {
  return !(v === false || String(v).toLowerCase() === 'false');
}

export function decide(x: ScoreInput, t: ScoreThresholds = DEFAULT_THRESHOLDS): Decision {
  const s = Number(x.fit_score);
  if (x.fit_score === '' || x.fit_score === null || x.fit_score === undefined || !Number.isFinite(s)) {
    return { recommendation: null, why: '' };
  }
  const ok = mustHavesMet(x.must_haves_met);
  const line = String(x.why ?? '').trim();
  const note = String(x.must_have_note ?? '').trim() || 'work samples';
  if (s >= t.proceedAt && ok) return { recommendation: 'proceed', why: `Score ${s}/10, meets the cutoff of ${t.proceedAt}. ${line}`.trim() };
  if (s >= t.proceedAt) return { recommendation: 'hold', why: `Score ${s}/10, but a must-have is missing: ${note}.` };
  if (s >= t.holdAt) return { recommendation: 'hold', why: `Score ${s}/10, below the cutoff of ${t.proceedAt}. ${line}`.trim() };
  return { recommendation: 'reject', why: `Score ${s}/10, well below the cutoff of ${t.proceedAt}. ${line}`.trim() };
}
