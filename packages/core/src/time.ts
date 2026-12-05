// Time-zone helpers built on Intl, so a company can be in any zone (the old app assumed IST everywhere).

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  weekday: number; // 1 = Monday ... 7 = Sunday (ISO), as the Slot Settings tab used
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(timeZone: string): Intl.DateTimeFormat {
  let f = fmtCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    });
    fmtCache.set(timeZone, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function isValidTimeZone(tz: string): boolean {
  try {
    fmt(tz);
    return true;
  } catch {
    return false;
  }
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const p: Record<string, string> = {};
  for (const part of fmt(timeZone).formatToParts(date)) p[part.type] = part.value;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: WEEKDAYS[p.weekday ?? ''] ?? 0,
  };
}

/** The UTC instant at which the wall clock in `timeZone` reads the given local date and time. */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  // two passes settle the offset, including across a daylight-saving change
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += wanted - shown;
  }
  return new Date(guess);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-10-06" for the local date in the zone. */
export function localDate(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** "2026-10-06 15:30" local time, the format the old Sheet used for stamps and slot keys. */
export function localStamp(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Parse "YYYY-MM-DD HH:mm" as local time in the zone. Returns null for anything else. */
export function parseLocalStamp(s: string, timeZone: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  return zonedToUtc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), timeZone);
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function clock(hour: number, minute: number): string {
  const h = hour % 12 || 12;
  return `${h}:${pad(minute)} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** { day: "Tue, 6 Oct", time: "10:00 AM to 11:00 AM" } as shown to candidates and in emails. */
export function prettySlot(start: Date, minutes: number, timeZone: string): { day: string; time: string } {
  const a = zonedParts(start, timeZone);
  const b = zonedParts(new Date(start.getTime() + minutes * 60_000), timeZone);
  return {
    day: `${DAYS.at(a.weekday - 1)}, ${a.day} ${MONTHS.at(a.month - 1)}`,
    time: `${clock(a.hour, a.minute)} to ${clock(b.hour, b.minute)}`,
  };
}

/**
 * Candidate emails go out only inside the sending window (local hours, end exclusive).
 * Returns `date` itself when inside, else the next moment the window opens.
 */
export function nextSendTime(date: Date, timeZone: string, startHour: number, endHour: number): Date {
  if (startHour <= 0 && endHour >= 24) return date;
  const p = zonedParts(date, timeZone);
  if (p.hour >= startHour && p.hour < endHour) return date;
  const opensToday = zonedToUtc(p.year, p.month, p.day, startHour, 0, timeZone);
  if (p.hour < startHour) return opensToday;
  // after the window: same hour tomorrow (local), via noon so DST shifts cannot skip a day
  const noonTomorrow = new Date(zonedToUtc(p.year, p.month, p.day, 12, 0, timeZone).getTime() + 24 * 3600_000);
  const t = zonedParts(noonTomorrow, timeZone);
  return zonedToUtc(t.year, t.month, t.day, startHour, 0, timeZone);
}

/** "IST" for Asia/Kolkata (what candidates know), else the zone's short name, e.g. "GMT+4". */
export function tzLabel(timeZone: string, at: Date = new Date()): string {
  if (timeZone === 'Asia/Kolkata' || timeZone === 'Asia/Calcutta') return 'IST';
  const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(at).find((p) => p.type === 'timeZoneName');
  return part?.value ?? timeZone;
}

/** "India Standard Time" style long name, for the date tile in the confirmation email. */
export function tzLongName(timeZone: string, at: Date = new Date()): string {
  const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'long' }).formatToParts(at).find((p) => p.type === 'timeZoneName');
  return part?.value ?? timeZone;
}
