import { MODEL_FALLBACKS, type ModelOption } from '../../shared/types';
import { RESPONSE_SCHEMA, SYSTEM_PROMPT, USER_PROMPT } from './prompt';

// Overridable so the request and error handling can be tested against a local
// stub server without a real key or network access.
const API_ROOT =
  process.env.SCREEN_CAT_API_ROOT ?? 'https://generativelanguage.googleapis.com/v1beta';
const REQUEST_TIMEOUT_MS = 45_000;

export class InvalidKeyError extends Error {}
export class RateLimitError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}
export class ModelUnavailableError extends Error {}
export class TransientError extends Error {}

export interface Verdict {
  foundIssue: boolean;
  confidence: number;
  language: string;
  oneLiner: string;
  explanation: string;
  suggestedFix: string;
  /** Which model actually answered, which may differ from the one requested. */
  model: string;
}

interface GeminiErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{ '@type'?: string; retryDelay?: string }>;
  };
}

function parseRetryDelay(body: GeminiErrorBody): number | undefined {
  const raw = body.error?.details?.find((d) => d.retryDelay)?.retryDelay;
  if (!raw) return undefined;
  const seconds = Number.parseFloat(raw.replace('s', ''));
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

async function readError(response: Response): Promise<GeminiErrorBody> {
  try {
    return (await response.json()) as GeminiErrorBody;
  } catch {
    return {};
  }
}

function classify(status: number, body: GeminiErrorBody): Error {
  const message = body.error?.message ?? `HTTP ${status}`;
  if (status === 400 && /api.?key/i.test(message)) return new InvalidKeyError(message);
  if (status === 401 || status === 403) return new InvalidKeyError(message);
  if (status === 404) return new ModelUnavailableError(message);
  if (status === 429) return new RateLimitError(message, parseRetryDelay(body));
  if (status >= 500) return new TransientError(message);
  return new Error(message);
}

/**
 * Validates a key by listing models. Doubles as the source for the model
 * dropdown, so a future rename on Google's side does not strand the user.
 */
export async function listModels(apiKey: string): Promise<ModelOption[]> {
  const response = await fetch(`${API_ROOT}/models?pageSize=200`, {
    headers: { 'x-goog-api-key': apiKey },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw classify(response.status, await readError(response));

  const body = (await response.json()) as {
    models?: Array<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }>;
  };

  const excluded = /image|embedding|aqa|tts|audio|live|veo|imagen|learnlm|robotics/i;
  const options = (body.models ?? [])
    .map((m) => ({
      id: (m.name ?? '').replace(/^models\//, ''),
      label: m.displayName || (m.name ?? '').replace(/^models\//, ''),
      methods: m.supportedGenerationMethods ?? [],
    }))
    .filter(
      (m) =>
        m.id.startsWith('gemini') &&
        !excluded.test(m.id) &&
        (m.methods.length === 0 || m.methods.includes('generateContent')),
    )
    // Flash and Lite variants are the ones with a usable free tier, so surface
    // them first rather than burying them under the Pro models.
    .sort((a, b) => {
      const rank = (id: string) => (/lite/.test(id) ? 0 : /flash/.test(id) ? 1 : 2);
      return rank(a.id) - rank(b.id) || a.id.localeCompare(b.id);
    })
    .map(({ id, label }) => ({ id, label }));

  return options;
}

function buildRequestBody(jpeg: Buffer) {
  return {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [
      {
        role: 'user',
        parts: [
          { inline_data: { mime_type: 'image/jpeg', data: jpeg.toString('base64') } },
          { text: USER_PROMPT },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 2048,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    },
  };
}

function extractText(payload: unknown): string {
  const candidate = (
    payload as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
  ).candidates?.[0];
  return (candidate?.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('')
    .trim();
}

function toVerdict(text: string, model: string): Verdict | null {
  if (!text) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Usually means the response was truncated. Treat as "nothing to say"
    // rather than surfacing a parse error the user cannot act on.
    return null;
  }
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return {
    foundIssue: parsed.found_issue === true,
    confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0,
    language: str(parsed.language),
    oneLiner: str(parsed.one_liner),
    explanation: str(parsed.explanation),
    suggestedFix: str(parsed.suggested_fix),
    model,
  };
}

async function callModel(apiKey: string, model: string, jpeg: Buffer): Promise<Verdict | null> {
  const response = await fetch(`${API_ROOT}/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(buildRequestBody(jpeg)),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw classify(response.status, await readError(response));
  return toVerdict(extractText(await response.json()), model);
}

export interface ReviewResult {
  verdict: Verdict | null;
  /** Set when a fallback answered, so the caller can persist the working model. */
  usedModel: string;
}

/**
 * Reviews one screenshot. Walks the fallback chain when a model id has been
 * retired, but never retries on rate limits: that is the limiter's business.
 */
export async function reviewScreenshot(
  apiKey: string,
  preferredModel: string,
  jpeg: Buffer,
): Promise<ReviewResult> {
  const chain = [preferredModel, ...MODEL_FALLBACKS.filter((m) => m !== preferredModel)];
  let lastError: Error | null = null;

  for (const model of chain) {
    try {
      return { verdict: await callModel(apiKey, model, jpeg), usedModel: model };
    } catch (error) {
      if (error instanceof ModelUnavailableError) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }
  throw lastError ?? new ModelUnavailableError('No usable Gemini model found');
}
