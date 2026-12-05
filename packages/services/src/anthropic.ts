// Reading and scoring applications with Claude, through the official SDK. The system prompt (scoring guide + open jobs)
// is the same for every application, so it is cached: repeat calls within minutes pay ~10% for that part.
import Anthropic from '@anthropic-ai/sdk';
import { AiAccountError, type Ai, type AiResult } from './providers.ts';

/** US dollars per million tokens: [input, output]. Cache writes cost 1.25x input, cache reads 0.1x. */
const PRICES: Record<string, [number, number]> = {
  'claude-haiku-4-5': [1, 5],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-4-6': [3, 15],
  'claude-sonnet-5': [2, 10],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};

/** Cost of one call in millionths of a dollar (stored as an integer). Unknown models are priced as Haiku 4.5. */
export function costMicroUsd(model: string, u: AiResult['usage']): number {
  const [inp, out] = PRICES[model] ?? PRICES['claude-haiku-4-5']!;
  return Math.round(u.input * inp + u.output * out + u.cacheWrite * inp * 1.25 + u.cacheRead * inp * 0.1);
}

export class AnthropicAi implements Ai {
  private readonly client: Anthropic;
  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
  }

  async complete(req: { model: string; system: string; user: string; maxTokens: number }): Promise<AiResult> {
    try {
      const r = await this.client.messages.create({
        model: req.model,
        max_tokens: req.maxTokens,
        system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: req.user }],
      });
      const text = r.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      if (r.stop_reason === 'refusal') throw new Error('The AI declined to read this application');
      return {
        text,
        model: r.model,
        usage: {
          input: r.usage.input_tokens,
          output: r.usage.output_tokens,
          cacheRead: r.usage.cache_read_input_tokens ?? 0,
          cacheWrite: r.usage.cache_creation_input_tokens ?? 0,
        },
      };
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        throw new AiAccountError('auth', 'The Anthropic API key was refused. Enter a new key in Settings > Integrations.');
      }
      if (err instanceof Anthropic.APIError) {
        const type = (err.error as { error?: { type?: string } } | undefined)?.error?.type;
        if (type === 'billing_error' || /credit balance/i.test(err.message)) {
          throw new AiAccountError('credit', 'The Anthropic account has run out of credit. Top up at console.anthropic.com, under Plans & Billing.');
        }
      }
      throw err;
    }
  }
}
