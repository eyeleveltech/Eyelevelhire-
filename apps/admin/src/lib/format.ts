// Dates and numbers the way the team reads them: IST, "Tue, 8 Dec", "10:30 am", ₹ and lakh grouping.
export const TZ = 'Asia/Kolkata';

const parts = (d: Date, opts: Intl.DateTimeFormatOptions) => {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-IN', { timeZone: TZ, ...opts }).formatToParts(d)) out[p.type] = p.value;
  return out;
};

const toDate = (v: string | Date | null | undefined): Date | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "Tue, 8 Dec" (adds the year when it is not this year) */
export function fmtDay(v: string | Date | null | undefined): string {
  const d = toDate(v);
  if (!d) return '';
  const p = parts(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const thisYear = parts(new Date(), { year: 'numeric' }).year;
  return `${p.weekday}, ${p.day} ${p.month}${p.year !== thisYear ? ` ${p.year}` : ''}`;
}

/** "8 Dec" or "8 Dec 2025" */
export function fmtShortDate(v: string | Date | null | undefined): string {
  const d = toDate(v);
  if (!d) return '';
  const p = parts(d, { day: 'numeric', month: 'short', year: 'numeric' });
  const thisYear = parts(new Date(), { year: 'numeric' }).year;
  return `${p.day} ${p.month}${p.year !== thisYear ? ` ${p.year}` : ''}`;
}

/** "10:30 am" */
export function fmtTime(v: string | Date | null | undefined): string {
  const d = toDate(v);
  if (!d) return '';
  const p = parts(d, { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${p.hour}:${p.minute} ${(p.dayPeriod ?? '').toLowerCase()}`.trim();
}

/** "Tue, 8 Dec, 10:30 am" */
export function fmtDateTime(v: string | Date | null | undefined): string {
  const d = toDate(v);
  if (!d) return '';
  return `${fmtDay(d)}, ${fmtTime(d)}`;
}

/** YYYY-MM-DD of a moment, in IST. */
export function istDate(v: string | Date): string {
  const d = toDate(v) ?? new Date();
  const p = parts(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${p.year}-${p.month}-${p.day}`;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", else the date */
export function fmtAgo(v: string | Date | null | undefined): string {
  const d = toDate(v);
  if (!d) return '';
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 0) return fmtDateTime(d);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) {
    const n = Math.floor(s / 86400);
    return n === 1 ? 'yesterday' : `${n} days ago`;
  }
  return fmtShortDate(d);
}

/** "8 Dec 2026" from "2026-12-08" (a calendar date, no time zone shift) */
export function fmtYmd(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  const p = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).formatToParts(dt);
  const o: Record<string, string> = {};
  for (const x of p) o[x.type] = x.value;
  return `${o.weekday}, ${o.day} ${o.month} ${o.year}`;
}

export const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;
export const usdExact = (n: number) => `$${n.toFixed(n < 0.1 ? 4 : 2)}`;
export const num = (n: number) => new Intl.NumberFormat('en-IN').format(n);

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "10 am", "12 pm", "4:30 pm" for a slot that starts `minutes` after midnight */
export function clock(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const ap = h < 12 ? 'am' : 'pm';
  return m ? `${h12}:${String(m).padStart(2, '0')} ${ap}` : `${h12} ${ap}`;
}

export function hourLabel(h: number): string {
  if (h === 24) return 'midnight (end of day)';
  if (h === 0) return '12 am (midnight)';
  return clock(h * 60);
}

/** Phone numbers are stored as 10 digits: show them as "98400 12345". */
export function fmtPhone(p: string | null | undefined): string {
  if (!p) return '';
  const d = p.replace(/\D/g, '');
  if (d.length === 10) return `${d.slice(0, 5)} ${d.slice(5)}`;
  return p;
}

export function firstName(name: string | null | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? '';
}

export function initials(name: string | null | undefined): string {
  const w = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1]?.[0] ?? '') : '')).toUpperCase() || '?';
}

/** "currentCtc" -> "Current CTC" */
export function humanKey(k: string): string {
  const s = k
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/\bctc\b/g, 'CTC')
    .replace(/\bcv\b/g, 'CV')
    .replace(/\bai\b/g, 'AI')
    .replace(/\burl\b/g, 'URL');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.map(show).filter(Boolean).join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
