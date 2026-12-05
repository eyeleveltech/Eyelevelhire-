// Open interview slots, ported from openSlots() in lib/google.js, now time-zone aware and driven by settings.
import type { SchedulingSettings } from './settings.ts';
import { localDate, localStamp, prettySlot, zonedParts, zonedToUtc } from './time.ts';

export interface Slot {
  key: string; // "2026-10-06 10:00" in the company's local time (same format as the old Sheet)
  startsAt: Date;
  seatsLeft: number | null; // null = no limit
  day: string;
  time: string;
}

/**
 * @param booked how many active bookings each slot already has, keyed by slot key
 */
export function openSlots(s: SchedulingSettings, booked: Record<string, number>, now: Date, timeZone: string): Slot[] {
  const out: Slot[] = [];
  const earliest = now.getTime() + s.minNoticeHours * 3600_000;
  const today = zonedParts(now, timeZone);
  const stepMinutes = s.slotMinutes;
  for (let i = 0; i <= s.bookingWindowDays; i++) {
    // walk calendar days via local noon, so daylight-saving changes cannot skip or repeat a day
    const noon = new Date(zonedToUtc(today.year, today.month, today.day, 12, 0, timeZone).getTime() + i * 86_400_000);
    const d = zonedParts(noon, timeZone);
    const ymd = localDate(noon, timeZone);
    if (!s.openWeekdays.includes(d.weekday) || s.blockedDates.includes(ymd)) continue;
    for (let m = s.firstSlotHour * 60; m <= s.lastSlotHour * 60; m += stepMinutes) {
      const startsAt = zonedToUtc(d.year, d.month, d.day, Math.floor(m / 60), m % 60, timeZone);
      if (startsAt.getTime() < earliest) continue;
      const key = localStamp(startsAt, timeZone);
      const taken = booked[key] ?? 0;
      const seatsLeft = s.seatsPerSlot > 0 ? s.seatsPerSlot - taken : null;
      out.push({ key, startsAt, seatsLeft, ...prettySlot(startsAt, s.slotMinutes, timeZone) });
    }
  }
  return out;
}

export function findSlot(slots: Slot[], key: string): Slot | undefined {
  return slots.find((x) => x.key === key);
}
