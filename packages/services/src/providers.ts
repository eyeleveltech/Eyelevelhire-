// What the system needs from the outside world, as small interfaces. The real versions talk to Google, Anthropic and
// ElevenLabs with keys an admin enters in the admin panel; tests use the in-memory fakes in fakes.ts.
import type { Db } from '@eyelevel/db';

export interface OutgoingMail {
  fromName: string;
  fromEmail: string;
  to: string;
  cc: string[];
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
}
export interface Mailer {
  send(m: OutgoingMail): Promise<{ id: string }>;
}

export interface InboxAttachment {
  filename: string;
  mimeType: string;
  data: Buffer;
}
export interface InboxMessage {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  date: Date;
  text: string;
  attachments: InboxAttachment[];
}
export interface Inbox {
  /** Message ids matching a Gmail search, newest first. */
  search(query: string, max?: number): Promise<string[]>;
  get(id: string): Promise<InboxMessage>;
}

/** One shared calendar event per interview slot; candidates and interviewers are its guests. */
export interface SlotEvent {
  slotKey: string;
  start: Date;
  end: Date;
  title: string;
  description: string;
  location: string;
  timeZone: string;
}
export interface Calendar {
  /** Adds the guest (creating the slot's event if needed). Returns the event id. */
  addGuest(ev: SlotEvent, email: string): Promise<string>;
  removeGuest(slotKey: string, email: string): Promise<void>;
}

export interface AiUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}
export interface AiResult {
  text: string;
  model: string;
  usage: AiUsage;
}
export interface Ai {
  complete(req: { model: string; system: string; user: string; maxTokens: number }): Promise<AiResult>;
}
/** The AI account cannot be used (no credit, bad key). Not worth retrying until an admin fixes it. */
export class AiAccountError extends Error {
  constructor(
    readonly reason: 'credit' | 'auth',
    message: string,
  ) {
    super(message);
    this.name = 'AiAccountError';
  }
}

export interface VoiceConversation {
  id: string;
  agentId: string;
  status: string; // initiated | in-progress | processing | done | failed
  /** Whatever the browser sent when it started the call (dynamic variables). Used to tie it to a candidate. */
  clientData: unknown;
  /** at = seconds into the call, when ElevenLabs gives it. */
  transcript: { role: string; message: string; at?: number | null }[];
  dataCollection: Record<string, unknown>;
  summary: string;
  durationSecs?: number | null;
  hasAudio?: boolean;
}
export interface Voice {
  agentId: string;
  signedUrl(): Promise<string>;
  /** Opens a real call and ends it as soon as ElevenLabs accepts it; throws ElevenLabs' reason when it refuses. */
  testCall(variables: Record<string, string>): Promise<void>;
  getConversation(id: string): Promise<VoiceConversation>;
  /** The call's recording, or null when ElevenLabs has none (not kept, or deleted). */
  getAudio(id: string): Promise<{ data: Buffer; contentType: string } | null>;
}

/** Meta's WhatsApp Cloud API: approved templates only (a business cannot start a chat with free text). */
export interface WhatsApp {
  /** Language code the templates were approved in ("en", "en_US"...). */
  language: string;
  /** `button` fills the {{1}} at the end of the template's URL button, when it has one. */
  sendTemplate(to: string, name: string, language: string, params: string[], button?: string): Promise<{ id: string }>;
  /** The connected business number, e.g. "EyeLevel Growth Studio (+91 98765 43210)". Throws when the token or id is wrong. */
  check(): Promise<string>;
}

export interface OrgProviders {
  /** The connected Google account (sends email, reads the hiring inbox, keeps the calendar). */
  googleEmail: string | null;
  mailer: Mailer | null;
  inbox: Inbox | null;
  calendar: Calendar | null;
  ai: Ai | null;
  voice: Voice | null;
  whatsapp: WhatsApp | null;
}
export type ProviderFactory = (orgId: string) => Promise<OrgProviders>;

export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
}

export interface ServiceConfig {
  /** Public address of this app, for candidate links and buttons in emails. */
  appUrl: string;
  masterKey: Buffer;
  google: { clientId: string; clientSecret: string } | null;
}

/** Everything a service function needs. Built once by the API / worker process. */
export interface Deps {
  db: Db;
  config: ServiceConfig;
  providers: ProviderFactory;
  storage: Storage;
  now: () => Date;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}
