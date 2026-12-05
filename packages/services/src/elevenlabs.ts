// Tara, the AI recruiter: an ElevenLabs conversational agent the candidate talks to in the browser (ported from lib/talk.js).
// The agent is private: the browser gets a short-lived signed URL from us, and we read the result back afterwards.
import { createHmac } from 'node:crypto';
import { safeEqual } from '@eyelevel/core';
import type { Voice, VoiceConversation } from './providers.ts';

export class ElevenLabsVoice implements Voice {
  constructor(
    private readonly apiKey: string,
    readonly agentId: string,
  ) {}

  private async api<T>(path: string): Promise<T> {
    const r = await fetch(`https://api.elevenlabs.io${path}`, { headers: { 'xi-api-key': this.apiKey } });
    const text = await r.text();
    if (!r.ok) throw new Error(`ElevenLabs ${r.status} ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  async signedUrl(): Promise<string> {
    const j = await this.api<{ signed_url?: string }>(`/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(this.agentId)}`);
    if (!j.signed_url) throw new Error('ElevenLabs returned no signed URL');
    return j.signed_url;
  }

  async getConversation(id: string): Promise<VoiceConversation> {
    return parseConversation(await this.api<RawConversation>(`/v1/convai/conversations/${encodeURIComponent(id)}`));
  }
}

export interface RawConversation {
  conversation_id?: string;
  agent_id?: string;
  status?: string;
  conversation_initiation_client_data?: unknown;
  transcript?: { role?: string; message?: string | null }[];
  analysis?: { data_collection_results?: Record<string, { value?: unknown }>; transcript_summary?: string } | null;
}

export function parseConversation(c: RawConversation): VoiceConversation {
  const dc = c.analysis?.data_collection_results ?? {};
  return {
    id: c.conversation_id ?? '',
    agentId: c.agent_id ?? '',
    status: c.status ?? '',
    clientData: c.conversation_initiation_client_data ?? {},
    transcript: (c.transcript ?? []).map((t) => ({ role: t.role ?? '', message: t.message ?? '' })),
    dataCollection: Object.fromEntries(Object.entries(dc).map(([k, v]) => [k, v?.value])),
    summary: c.analysis?.transcript_summary ?? '',
  };
}

/**
 * Checks the "ElevenLabs-Signature: t=<unix seconds>,v0=<hex hmac>" header of a post-call webhook.
 * The HMAC is SHA-256 over "<t>.<raw body>" with the webhook secret. Older than 30 minutes = refused.
 */
export function verifyElevenLabsSignature(header: string | undefined, rawBody: string, secret: string, now = Date.now()): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > 30 * 60) return false;
  const want = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  return typeof parts.v0 === 'string' && safeEqual(parts.v0, want);
}
