import { describe, expect, it } from 'vitest';
import {
  canTransition,
  decide,
  decryptSecret,
  defaultSettings,
  duplicateGroups,
  encryptSecret,
  hashToken,
  localStamp,
  newToken,
  nextSendTime,
  normalizePhone,
  openSlots,
  parseLocalStamp,
  prettySlot,
  schedulingSchema,
  automationSchema,
  zonedToUtc,
  can,
  canAssignRole,
  STAGES,
  TRANSITIONS,
} from '../src/index.ts';

const IST = 'Asia/Kolkata';

describe('decide (ported Proceed / Hold / Reject rule)', () => {
  it('proceeds at 7+ with must-haves met', () => {
    expect(decide({ fit_score: 7, must_haves_met: true, why: 'Strong portfolio.' })).toEqual({
      recommendation: 'proceed',
      why: 'Score 7/10, meets the cutoff of 7. Strong portfolio.',
    });
  });
  it('holds 7+ when a must-have is missing, naming it', () => {
    expect(decide({ fit_score: 9, must_haves_met: 'false', must_have_note: 'no showreel' })).toEqual({
      recommendation: 'hold',
      why: 'Score 9/10, but a must-have is missing: no showreel.',
    });
  });
  it('holds 5-6 and rejects 4 or less', () => {
    expect(decide({ fit_score: 5 }).recommendation).toBe('hold');
    expect(decide({ fit_score: 4 }).recommendation).toBe('reject');
  });
  it('gives no recommendation without a number', () => {
    expect(decide({ fit_score: '' }).recommendation).toBeNull();
    expect(decide({ fit_score: 'n/a' }).recommendation).toBeNull();
  });
  it('uses custom cutoffs from settings', () => {
    expect(decide({ fit_score: 6 }, { proceedAt: 6, holdAt: 4 }).recommendation).toBe('proceed');
  });
});

describe('stages', () => {
  it('every stage has a transition list naming only real stages', () => {
    for (const s of STAGES) for (const t of TRANSITIONS[s]) expect(STAGES).toContain(t);
  });
  it('follows the lifecycle', () => {
    expect(canTransition('ai_scored', 'shortlisted')).toBe(true);
    expect(canTransition('screening_sent', 'expired')).toBe(true);
    expect(canTransition('received', 'hired')).toBe(false);
    expect(canTransition('hired', 'received')).toBe(false);
  });
});

describe('time zones', () => {
  it('converts IST wall clock to UTC', () => {
    expect(zonedToUtc(2026, 10, 6, 10, 0, IST).toISOString()).toBe('2026-10-06T04:30:00.000Z');
  });
  it('round-trips the old Sheet stamp format', () => {
    const d = parseLocalStamp('2026-10-05 15:30', IST)!;
    expect(localStamp(d, IST)).toBe('2026-10-05 15:30');
    expect(parseLocalStamp('5 Oct', IST)).toBeNull();
  });
  it('handles a zone with daylight saving', () => {
    // 10:00 in London on 1 July is 09:00 UTC (BST), on 1 Dec is 10:00 UTC
    expect(zonedToUtc(2026, 7, 1, 10, 0, 'Europe/London').toISOString()).toBe('2026-07-01T09:00:00.000Z');
    expect(zonedToUtc(2026, 12, 1, 10, 0, 'Europe/London').toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });
  it('formats slots the way candidates saw them', () => {
    expect(prettySlot(zonedToUtc(2026, 10, 6, 10, 0, IST), 60, IST)).toEqual({ day: 'Tue, 6 Oct', time: '10:00 AM to 11:00 AM' });
  });
  it('holds candidate emails until the sending window opens', () => {
    const late = zonedToUtc(2026, 10, 6, 22, 15, IST);
    expect(localStamp(nextSendTime(late, IST, 8, 21), IST)).toBe('2026-10-07 08:00');
    const early = zonedToUtc(2026, 10, 6, 6, 0, IST);
    expect(localStamp(nextSendTime(early, IST, 8, 21), IST)).toBe('2026-10-06 08:00');
    const inside = zonedToUtc(2026, 10, 6, 12, 0, IST);
    expect(nextSendTime(inside, IST, 8, 21)).toEqual(inside);
  });
});

describe('openSlots (ported from lib/google.js)', () => {
  const s = defaultSettings().scheduling;
  // Monday 5 Oct 2026, 09:00 IST
  const now = zonedToUtc(2026, 10, 5, 9, 0, IST);

  it('opens 10:00 to 16:00 on Mon-Sat and needs 2 hours notice', () => {
    const slots = openSlots(s, {}, now, IST);
    const today = slots.filter((x) => x.key.startsWith('2026-10-05'));
    expect(today.map((x) => x.key.slice(11))).toEqual(['11:00', '12:00', '13:00', '14:00', '15:00', '16:00']);
    expect(slots.some((x) => x.key.startsWith('2026-10-11'))).toBe(false); // Sunday
  });
  it('counts seats and skips blocked dates', () => {
    const slots = openSlots({ ...s, blockedDates: ['2026-10-06'] }, { '2026-10-05 11:00': 10 }, now, IST);
    expect(slots.find((x) => x.key === '2026-10-05 11:00')!.seatsLeft).toBe(0);
    expect(slots.some((x) => x.key.startsWith('2026-10-06'))).toBe(false);
  });
  it('treats 0 seats as no limit', () => {
    expect(openSlots({ ...s, seatsPerSlot: 0 }, {}, now, IST)[0]!.seatsLeft).toBeNull();
  });
});

describe('settings validation', () => {
  it('accepts the defaults', () => {
    const d = defaultSettings();
    expect(schedulingSchema.safeParse(d.scheduling).success).toBe(true);
    expect(automationSchema.safeParse(d.automation).success).toBe(true);
  });
  it('rejects a window that ends before it starts', () => {
    const d = defaultSettings().automation;
    expect(automationSchema.safeParse({ ...d, sendWindowStartHour: 21, sendWindowEndHour: 8 }).success).toBe(false);
  });
});

describe('repeat applicants', () => {
  it('links rows through a shared email or phone, oldest first', () => {
    const at = (d: string) => new Date(d);
    const groups = duplicateGroups([
      { id: 'a', email: 'Ravi@x.com', phone: null, receivedAt: at('2026-09-01') },
      { id: 'b', email: 'ravi@x.com', phone: '+91 98765 43210', receivedAt: at('2026-08-01') },
      { id: 'c', email: 'other@x.com', phone: '9876543210', receivedAt: at('2026-10-01') },
      { id: 'd', email: 'solo@x.com', phone: null, receivedAt: at('2026-10-01') },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.map((r) => r.id)).toEqual(['b', 'a', 'c']);
  });
  it('normalises Indian phone numbers', () => {
    expect(normalizePhone('+91-98765 43210')).toBe('9876543210');
    expect(normalizePhone('12345')).toBe('');
  });
});

describe('crypto', () => {
  it('hashes tokens and encrypts secrets', () => {
    const t = newToken();
    expect(t.length).toBeGreaterThanOrEqual(24);
    expect(hashToken(t)).toBe(hashToken(t));
    const key = Buffer.alloc(32, 7);
    const sealed = encryptSecret('refresh-token-123', key);
    expect(sealed).not.toContain('refresh-token-123');
    expect(decryptSecret(sealed, key)).toBe('refresh-token-123');
    expect(() => decryptSecret(sealed, Buffer.alloc(32, 8))).toThrow();
  });
});

describe('permissions', () => {
  it('lets recruiters move candidates but not change settings', () => {
    expect(can('recruiter', 'applications.write')).toBe(true);
    expect(can('recruiter', 'settings.write')).toBe(false);
    expect(can('interviewer', 'applications.read_salary')).toBe(false);
  });
  it('only an owner can make an owner', () => {
    expect(canAssignRole('admin', 'owner')).toBe(false);
    expect(canAssignRole('owner', 'owner')).toBe(true);
    expect(canAssignRole('admin', 'recruiter')).toBe(true);
  });
});
