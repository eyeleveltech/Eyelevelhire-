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

  async testCall(variables: Record<string, string>): Promise<void> {
    const url = await this.signedUrl();
    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!WS) throw new Error('This server cannot open a test call (Node 22 or newer is needed). The call link itself works.');
    await new Promise<void>((resolve, reject) => {
      const ws = new WS(url);
      let accepted = false;
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('ElevenLabs did not answer within 15 seconds.'));
      }, 15_000);
      ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'conversation_initiation_client_data', dynamic_variables: variables })));
      ws.addEventListener('message', (e) => {
        try {
          if (JSON.parse(String(e.data)).type === 'conversation_initiation_metadata') {
            accepted = true;
            clearTimeout(timer);
            ws.close(1000);
            resolve();
          }
        } catch {
          /* audio or other frames */
        }
      });
      ws.addEventListener('close', (e) => {
        clearTimeout(timer);
        if (!accepted) reject(new Error(`ElevenLabs refused the call: ${e.reason || `connection closed (code ${e.code})`}`));
      });
      ws.addEventListener('error', () => {
        /* followed by close, which carries the reason */
      });
    });
  }

  async getConversation(id: string): Promise<VoiceConversation> {
    return parseConversation(await this.api<RawConversation>(`/v1/convai/conversations/${encodeURIComponent(id)}`));
  }

  async getAudio(id: string): Promise<{ data: Buffer; contentType: string } | null> {
    const r = await fetch(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(id)}/audio`, { headers: { 'xi-api-key': this.apiKey }, signal: AbortSignal.timeout(30_000) });
    if (r.status === 404 || r.status === 422) return null;
    if (!r.ok) throw new Error(`ElevenLabs ${r.status} ${(await r.text()).slice(0, 200)}`);
    return { data: Buffer.from(await r.arrayBuffer()), contentType: r.headers.get('content-type') || 'audio/mpeg' };
  }
}

export interface RawConversation {
  conversation_id?: string;
  agent_id?: string;
  status?: string;
  conversation_initiation_client_data?: unknown;
  transcript?: { role?: string; message?: string | null; time_in_call_secs?: number | null }[];
  analysis?: { data_collection_results?: Record<string, { value?: unknown }>; transcript_summary?: string } | null;
  metadata?: { call_duration_secs?: number | null } | null;
  has_audio?: boolean;
}

export function parseConversation(c: RawConversation): VoiceConversation {
  const dc = c.analysis?.data_collection_results ?? {};
  return {
    id: c.conversation_id ?? '',
    agentId: c.agent_id ?? '',
    status: c.status ?? '',
    clientData: c.conversation_initiation_client_data ?? {},
    transcript: (c.transcript ?? []).map((t) => ({ role: t.role ?? '', message: t.message ?? '', at: typeof t.time_in_call_secs === 'number' ? t.time_in_call_secs : null })),
    dataCollection: Object.fromEntries(Object.entries(dc).map(([k, v]) => [k, v?.value])),
    summary: c.analysis?.transcript_summary ?? '',
    durationSecs: typeof c.metadata?.call_duration_secs === 'number' ? c.metadata.call_duration_secs : null,
    hasAudio: c.has_audio ?? undefined,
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
