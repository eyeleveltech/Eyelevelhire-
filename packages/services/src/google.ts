// Google, ported from lib/google.js: one OAuth refresh token (stored encrypted) gives Gmail (read the hiring inbox,
// send email) and Calendar (one shared event per interview slot). Plain REST calls, no Google SDK.
import type { Calendar, Inbox, InboxAttachment, InboxMessage, Mailer, OutgoingMail, SlotEvent } from './providers.ts';

export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/calendar',
];

export function googleAuthUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'select_account consent', // always ask which account (e.g. hr@), and always return a refresh token
    include_granted_scopes: 'true',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

/** Swaps the code from Google's redirect for a refresh token and the account's email address. */
export async function exchangeGoogleCode(
  creds: { clientId: string; clientSecret: string },
  code: string,
  redirectUri: string,
): Promise<{ refreshToken: string; email: string }> {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
  });
  const j = (await r.json()) as { refresh_token?: string; access_token?: string; error_description?: string };
  if (!r.ok || !j.refresh_token || !j.access_token) throw new Error(`Google did not return a refresh token: ${j.error_description ?? r.status}`);
  const u = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${j.access_token}` } });
  const info = (await u.json()) as { email?: string };
  if (!info.email) throw new Error('Google did not say which account was connected');
  return { refreshToken: j.refresh_token, email: info.email.toLowerCase() };
}

export class GoogleAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleAuthError';
  }
}

interface GmailPart {
  mimeType?: string;
  filename?: string;
  body?: { data?: string; attachmentId?: string };
  parts?: GmailPart[];
  headers?: { name: string; value: string }[];
}

function* walk(part: GmailPart): Generator<GmailPart> {
  yield part;
  for (const p of part.parts ?? []) yield* walk(p);
}

export function htmlToText(s: string): string {
  return s
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' : ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);
const cleanHeader = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

/** RFC 2822 message with a text and an HTML part, as Gmail's send API wants it. */
export function buildMime(m: OutgoingMail): string {
  const boundary = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const from = m.fromName ? `${encodeHeader(cleanHeader(m.fromName))} <${cleanHeader(m.fromEmail)}>` : cleanHeader(m.fromEmail);
  return [
    `To: ${cleanHeader(m.to)}`,
    ...(m.cc.length ? [`Cc: ${m.cc.map(cleanHeader).join(', ')}`] : []),
    `From: ${from}`,
    ...(m.replyTo ? [`Reply-To: ${cleanHeader(m.replyTo)}`] : []),
    `Subject: =?UTF-8?B?${Buffer.from(cleanHeader(m.subject)).toString('base64')}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(m.text).toString('base64').replace(/(.{76})/g, '$1\r\n'),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(m.html).toString('base64').replace(/(.{76})/g, '$1\r\n'),
    `--${boundary}--`,
  ].join('\r\n');
}

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CAL = 'https://www.googleapis.com/calendar/v3';

export class GoogleClient implements Mailer, Inbox, Calendar {
  private token: { value: string; exp: number } | null = null;
  private calendarId: string | null = null;

  constructor(
    private readonly creds: { clientId: string; clientSecret: string },
    private readonly refreshToken: string,
    private readonly calendarName: string,
    private readonly timeZone: string,
  ) {}

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.exp) return this.token.value;
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.creds.clientId, client_secret: this.creds.clientSecret, refresh_token: this.refreshToken, grant_type: 'refresh_token' }),
    });
    const j = (await r.json()) as { access_token?: string; expires_in?: number; error?: string };
    // invalid_grant = the person revoked access or the token expired: an admin must reconnect
    if (!j.access_token) throw new GoogleAuthError(`Google sign-in failed (${j.error ?? r.status}). Reconnect Google in Settings > Integrations.`);
    this.token = { value: j.access_token, exp: Date.now() + ((j.expires_in ?? 3600) - 60) * 1000 };
    return this.token.value;
  }

  private async api<T>(url: string, init: RequestInit = {}): Promise<T> {
    const r = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`Google ${r.status}: ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  // ---------- Gmail ----------
  async send(m: OutgoingMail): Promise<{ id: string }> {
    const j = await this.api<{ id: string }>(`${GMAIL}/messages/send`, { method: 'POST', body: JSON.stringify({ raw: b64url(buildMime(m)) }) });
    return { id: j.id };
  }

  async search(query: string, max = 200): Promise<string[]> {
    const ids: string[] = [];
    let pageToken = '';
    while (ids.length < max) {
      const q = new URLSearchParams({ q: query, maxResults: String(Math.min(100, max - ids.length)) });
      if (pageToken) q.set('pageToken', pageToken);
      const j = await this.api<{ messages?: { id: string }[]; nextPageToken?: string }>(`${GMAIL}/messages?${q}`);
      ids.push(...(j.messages ?? []).map((m) => m.id));
      if (!j.nextPageToken) break;
      pageToken = j.nextPageToken;
    }
    return ids;
  }

  async get(id: string): Promise<InboxMessage> {
    const msg = await this.api<{ id: string; threadId: string; internalDate: string; payload: GmailPart }>(`${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
    const header = (name: string) => msg.payload.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
    const plain: string[] = [];
    const html: string[] = [];
    const attachments: InboxAttachment[] = [];
    for (const p of walk(msg.payload)) {
      const mt = p.mimeType ?? '';
      if (p.filename) {
        let data: Buffer | null = null;
        if (p.body?.attachmentId) {
          const a = await this.api<{ data: string }>(`${GMAIL}/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(p.body.attachmentId)}`);
          data = Buffer.from(a.data, 'base64url');
        } else if (p.body?.data) data = Buffer.from(p.body.data, 'base64url');
        if (data) attachments.push({ filename: p.filename, mimeType: mt || 'application/octet-stream', data });
      } else if (p.body?.data && mt === 'text/plain') plain.push(Buffer.from(p.body.data, 'base64url').toString('utf8'));
      else if (p.body?.data && mt === 'text/html') html.push(Buffer.from(p.body.data, 'base64url').toString('utf8'));
    }
    return {
      id: msg.id,
      threadId: msg.threadId,
      from: header('From'),
      subject: header('Subject'),
      date: new Date(Number(msg.internalDate)),
      text: plain.join('\n').trim() || htmlToText(html.join('\n')),
      attachments,
    };
  }

  // ---------- Calendar ----------
  private async calId(): Promise<string> {
    if (this.calendarId) return this.calendarId;
    const list = await this.api<{ items?: { id: string; summary: string }[] }>(`${CAL}/users/me/calendarList?maxResults=250`);
    let c = list.items?.find((x) => x.summary === this.calendarName);
    if (!c) c = await this.api<{ id: string; summary: string }>(`${CAL}/calendars`, { method: 'POST', body: JSON.stringify({ summary: this.calendarName, timeZone: this.timeZone }) });
    this.calendarId = c.id;
    return c.id;
  }

  private async findEvent(slotKey: string): Promise<{ id: string; attendees?: { email: string }[] } | null> {
    const cal = encodeURIComponent(await this.calId());
    const q = new URLSearchParams({ privateExtendedProperty: `slot=${slotKey}`, singleEvents: 'true' });
    const found = await this.api<{ items?: { id: string; attendees?: { email: string }[] }[] }>(`${CAL}/calendars/${cal}/events?${q}`);
    return found.items?.[0] ?? null;
  }

  async addGuest(ev: SlotEvent, email: string): Promise<string> {
    const cal = encodeURIComponent(await this.calId());
    let event = await this.findEvent(ev.slotKey);
    if (!event) {
      event = await this.api(`${CAL}/calendars/${cal}/events`, {
        method: 'POST',
        body: JSON.stringify({
          summary: ev.title,
          location: ev.location,
          description: ev.description,
          start: { dateTime: ev.start.toISOString(), timeZone: ev.timeZone },
          end: { dateTime: ev.end.toISOString(), timeZone: ev.timeZone },
          guestsCanSeeOtherGuests: false,
          extendedProperties: { private: { slot: ev.slotKey } },
        }),
      });
    }
    const attendees = (event!.attendees ?? []).filter((a) => a.email.toLowerCase() !== email.toLowerCase());
    attendees.push({ email });
    await this.api(`${CAL}/calendars/${cal}/events/${event!.id}?sendUpdates=all`, { method: 'PATCH', body: JSON.stringify({ attendees }) });
    return event!.id;
  }

  async removeGuest(slotKey: string, email: string): Promise<void> {
    const event = await this.findEvent(slotKey);
    if (!event) return;
    const cal = encodeURIComponent(await this.calId());
    const attendees = (event.attendees ?? []).filter((a) => a.email.toLowerCase() !== email.toLowerCase());
    if (attendees.length === (event.attendees ?? []).length) return;
    await this.api(`${CAL}/calendars/${cal}/events/${event.id}?sendUpdates=all`, { method: 'PATCH', body: JSON.stringify({ attendees }) });
  }

  /** For the "test connection" button. */
  async ping(): Promise<void> {
    await this.api(`${GMAIL}/profile`);
  }
}
