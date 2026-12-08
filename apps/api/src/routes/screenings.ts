// The Tara call on the candidate's page: the full transcript and the recording. Both carry what the candidate said
// about pay, so only roles that may see salaries get them (the same rule as the CTC fields).
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { screeningSessions } from '@eyelevel/db';
import { turnsOf } from '@eyelevel/services';
import { auth, requirePermission } from '../app.ts';
import { notFound } from '../errors.ts';
import { assertVisible } from '../services/visibility.ts';

/** Recordings are fetched from ElevenLabs once and kept briefly, so seeking in the player does not fetch again. */
const AUDIO_TTL = 10 * 60_000;
const audioCache = new Map<string, { at: number; data: Buffer; type: string }>();
function remember(key: string, data: Buffer, type: string) {
  const now = Date.now();
  for (const [k, v] of audioCache) if (now - v.at > AUDIO_TTL) audioCache.delete(k);
  while (audioCache.size >= 8) audioCache.delete(audioCache.keys().next().value!);
  audioCache.set(key, { at: now, data, type });
}

export async function screeningRoutes(app: FastifyInstance) {
  const db = app.db;
  const deps = app.deps;
  const guard = { preHandler: requirePermission('applications.read_salary') };

  async function session(req: Parameters<typeof auth>[0], rawId: unknown) {
    const a = auth(req);
    const id = z.string().uuid().parse(rawId);
    const [s] = await db.select().from(screeningSessions).where(and(eq(screeningSessions.id, id), eq(screeningSessions.orgId, a.orgId)));
    if (!s) throw notFound('Conversation not found');
    await assertVisible(db, a, s.applicationId).catch(() => {
      throw notFound('Conversation not found');
    });
    return s;
  }

  // calls saved before transcripts were kept are read from ElevenLabs on first view, then kept
  app.get<{ Params: { id: string } }>('/screenings/:id/transcript', guard, async (req) => {
    const s = await session(req, req.params.id);
    if (s.transcript.length || !s.conversationId) return { transcript: s.transcript, durationSecs: s.durationSecs };
    const voice = (await deps.providers(s.orgId)).voice;
    if (!voice) return { transcript: [], durationSecs: s.durationSecs, note: 'ElevenLabs is not connected, so the transcript cannot be read.' };
    try {
      const conv = await voice.getConversation(s.conversationId);
      const transcript = turnsOf(conv);
      const durationSecs = conv.durationSecs ?? s.durationSecs;
      if (transcript.length) await db.update(screeningSessions).set({ transcript, durationSecs }).where(eq(screeningSessions.id, s.id));
      return { transcript, durationSecs };
    } catch (err) {
      req.log.warn({ err }, 'transcript fetch failed');
      return { transcript: [], durationSecs: s.durationSecs, note: 'ElevenLabs did not return this conversation. It may have been deleted there.' };
    }
  });

  app.get<{ Params: { id: string } }>('/screenings/:id/audio', guard, async (req, reply) => {
    const s = await session(req, req.params.id);
    if (!s.conversationId) throw notFound('No recording');
    let hit = audioCache.get(s.id);
    if (!hit || Date.now() - hit.at > AUDIO_TTL) {
      const voice = (await deps.providers(s.orgId)).voice;
      if (!voice) throw notFound('No recording');
      const audio = await voice.getAudio(s.conversationId);
      if (!audio) throw notFound('No recording');
      remember(s.id, audio.data, audio.contentType);
      hit = audioCache.get(s.id)!;
    }
    const { data, type } = hit;
    reply.header('Content-Type', type).header('Accept-Ranges', 'bytes').header('Cache-Control', 'private, max-age=600').header('X-Content-Type-Options', 'nosniff');
    // one byte range, so the player can seek
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (m && (m[1] || m[2])) {
      const size = data.length;
      let start = m[1] ? Number(m[1]) : size - Number(m[2]);
      let end = m[1] && m[2] ? Number(m[2]) : size - 1;
      start = Math.max(0, start);
      end = Math.min(end, size - 1);
      if (start > end) return reply.code(416).header('Content-Range', `bytes */${size}`).send();
      return reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`).header('Content-Length', end - start + 1).send(data.subarray(start, end + 1));
    }
    return reply.header('Content-Length', data.length).send(data);
  });
}
