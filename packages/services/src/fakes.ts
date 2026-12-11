// In-memory stand-ins for Google, Anthropic and ElevenLabs. The tests drive the whole candidate journey with these,
// so every rule is checked without real keys or real emails.
import type { Ai, AiResult, Calendar, Inbox, InboxMessage, Mailer, OrgProviders, OutgoingMail, ProviderFactory, SlotEvent, Voice, VoiceConversation, WhatsApp } from './providers.ts';
import { AiAccountError } from './providers.ts';
import { WhatsAppError } from './whatsapp.ts';

export class FakeMailer implements Mailer {
  readonly sent: (OutgoingMail & { id: string })[] = [];
  failNext = 0;
  async send(m: OutgoingMail) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('fake send failure');
    }
    const id = `msg-${this.sent.length + 1}`;
    this.sent.push({ ...m, id });
    return { id };
  }
  to(email: string) {
    return this.sent.filter((m) => m.to.toLowerCase() === email.toLowerCase());
  }
}

export class FakeInbox implements Inbox {
  readonly messages = new Map<string, InboxMessage>();
  queries: string[] = [];
  add(m: Omit<InboxMessage, 'threadId'> & { threadId?: string }) {
    this.messages.set(m.id, { threadId: m.id, ...m });
  }
  async search(query: string) {
    this.queries.push(query);
    return [...this.messages.values()].sort((a, b) => b.date.getTime() - a.date.getTime()).map((m) => m.id);
  }
  async get(id: string) {
    const m = this.messages.get(id);
    if (!m) throw new Error('not found');
    return m;
  }
}

export class FakeCalendar implements Calendar {
  readonly events = new Map<string, { ev: SlotEvent; guests: Set<string> }>();
  async addGuest(ev: SlotEvent, email: string) {
    let e = this.events.get(ev.slotKey);
    if (!e) this.events.set(ev.slotKey, (e = { ev, guests: new Set() }));
    e.guests.add(email.toLowerCase());
    return `event-${ev.slotKey}`;
  }
  async removeGuest(slotKey: string, email: string) {
    this.events.get(slotKey)?.guests.delete(email.toLowerCase());
  }
  guests(slotKey: string) {
    return [...(this.events.get(slotKey)?.guests ?? [])];
  }
}

/** Answers with whatever `respond` returns for the user message (a JSON object becomes the reply text). */
export class FakeAi implements Ai {
  calls: { model: string; system: string; user: string }[] = [];
  outOfCredit = false;
  constructor(public respond: (user: string) => Record<string, unknown> | string = () => ({})) {}
  async complete(req: { model: string; system: string; user: string; maxTokens: number }): Promise<AiResult> {
    this.calls.push(req);
    if (this.outOfCredit) throw new AiAccountError('credit', 'The Anthropic account has run out of credit.');
    const r = this.respond(req.user);
    return { text: typeof r === 'string' ? r : JSON.stringify(r), model: req.model, usage: { input: 3000, output: 400, cacheRead: 2000, cacheWrite: 0 } };
  }
}

export class FakeVoice implements Voice {
  readonly agentId = 'agent-test';
  readonly conversations = new Map<string, VoiceConversation>();
  /** Set to make the next call links fail as ElevenLabs would (wrong key, agent deleted ...). */
  signedUrlError: string | null = null;
  async signedUrl() {
    if (this.signedUrlError) throw new Error(this.signedUrlError);
    return 'wss://example.test/signed';
  }
  /** Set to make test calls refused, as ElevenLabs does when the agent is not available. */
  callError: string | null = null;
  readonly testCalls: Record<string, string>[] = [];
  async testCall(variables: Record<string, string>) {
    await this.signedUrl();
    if (this.callError) throw new Error(`ElevenLabs refused the call: ${this.callError}`);
    this.testCalls.push(variables);
  }
  readonly audio = new Map<string, Buffer>();
  async getConversation(id: string) {
    const c = this.conversations.get(id);
    if (!c) throw new Error('ElevenLabs 404');
    return c;
  }
  async getAudio(id: string) {
    const a = this.audio.get(id);
    return a ? { data: a, contentType: 'audio/mpeg' } : null;
  }
}

export class FakeWhatsApp implements WhatsApp {
  readonly language = 'en';
  readonly sent: { id: string; to: string; name: string; language: string; params: string[]; button?: string }[] = [];
  failNext = 0;
  /** Templates as approved in WhatsApp Manager, when they have fewer values than the app sends: name -> count. */
  readonly approvedParams = new Map<string, number>();
  async sendTemplate(to: string, name: string, language: string, params: string[], button?: string) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('fake WhatsApp failure');
    }
    const expected = this.approvedParams.get(name);
    if (expected !== undefined && expected !== params.length) {
      throw new WhatsAppError(132000, `Meta 132000: body: number of localizable_params (${params.length}) does not match the expected number of params (${expected})`);
    }
    const id = `wamid-${this.sent.length + 1}`;
    this.sent.push({ id, to, name, language, params, ...(button !== undefined ? { button } : {}) });
    return { id };
  }
  async check() {
    return 'Test Business (+91 90000 00000)';
  }
  to(phone: string) {
    return this.sent.filter((m) => m.to === phone);
  }
}

export interface FakeWorld {
  mailer: FakeMailer;
  inbox: FakeInbox;
  calendar: FakeCalendar;
  ai: FakeAi;
  voice: FakeVoice;
  whatsapp: FakeWhatsApp;
  googleEmail: string;
  /** Switch parts off to test "not connected". WhatsApp starts off: most tests are about email. */
  connected: { google: boolean; ai: boolean; voice: boolean; whatsapp: boolean };
}

export function fakeWorld(): FakeWorld {
  return {
    mailer: new FakeMailer(),
    inbox: new FakeInbox(),
    calendar: new FakeCalendar(),
    ai: new FakeAi(),
    voice: new FakeVoice(),
    whatsapp: new FakeWhatsApp(),
    googleEmail: 'hr@example.com',
    connected: { google: true, ai: true, voice: true, whatsapp: false },
  };
}

export function fakeProviders(w: FakeWorld): ProviderFactory {
  return async (): Promise<OrgProviders> => ({
    googleEmail: w.connected.google ? w.googleEmail : null,
    mailer: w.connected.google ? w.mailer : null,
    inbox: w.connected.google ? w.inbox : null,
    calendar: w.connected.google ? w.calendar : null,
    ai: w.connected.ai ? w.ai : null,
    voice: w.connected.voice ? w.voice : null,
    whatsapp: w.connected.whatsapp ? w.whatsapp : null,
  });
}
