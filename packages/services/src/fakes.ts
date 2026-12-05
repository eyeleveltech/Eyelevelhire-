// In-memory stand-ins for Google, Anthropic and ElevenLabs. The tests drive the whole candidate journey with these,
// so every rule is checked without real keys or real emails.
import type { Ai, AiResult, Calendar, Inbox, InboxMessage, Mailer, OrgProviders, OutgoingMail, ProviderFactory, SlotEvent, Voice, VoiceConversation } from './providers.ts';
import { AiAccountError } from './providers.ts';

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
  async signedUrl() {
    return 'wss://example.test/signed';
  }
  async getConversation(id: string) {
    const c = this.conversations.get(id);
    if (!c) throw new Error('ElevenLabs 404');
    return c;
  }
}

export interface FakeWorld {
  mailer: FakeMailer;
  inbox: FakeInbox;
  calendar: FakeCalendar;
  ai: FakeAi;
  voice: FakeVoice;
  googleEmail: string;
  /** Switch parts off to test "not connected". */
  connected: { google: boolean; ai: boolean; voice: boolean };
}

export function fakeWorld(): FakeWorld {
  return {
    mailer: new FakeMailer(),
    inbox: new FakeInbox(),
    calendar: new FakeCalendar(),
    ai: new FakeAi(),
    voice: new FakeVoice(),
    googleEmail: 'hr@example.com',
    connected: { google: true, ai: true, voice: true },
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
  });
}
