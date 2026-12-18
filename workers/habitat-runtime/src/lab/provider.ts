import { GEMINI_MODELS, runGemini, type GeminiModel, type GeminiPrompt, type GeminiResult, type GeminiUsage } from '../providers/gemini';

export const QWEN_LAB_MODEL = '@cf/qwen/qwen3-30b-a3b-fp8' as const;
export const GROQ_LAB_MODEL = 'openai/gpt-oss-20b' as const;
const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const LAB_MAX_RESPONSE_BYTES = 128 * 1024;
const LAB_DEFAULT_TIMEOUT_MS = 60_000;

export type LabModelResult = Omit<GeminiResult, 'model'> & { model: string };
type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

type OpenAIUsage = {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  total_tokens?: unknown;
  completion_tokens_details?: { reasoning_tokens?: unknown } | null;
};

type ChatEnvelope = {
  id?: unknown;
  model?: unknown;
  response?: unknown;
  choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>;
  usage?: OpenAIUsage;
  error?: { code?: unknown; type?: unknown; usage?: OpenAIUsage };
  x_groq?: { id?: unknown; usage?: OpenAIUsage };
};

export function isGeminiModel(model: string): model is GeminiModel {
  return (GEMINI_MODELS as readonly string[]).includes(model);
}

/** Per-model daily request caps keeping every free tier safely within budget:
 * Gemini Lite: 300 RPD; Gemini Flash: 20 RPD; Qwen 30B: 120 RPD (~400 of
 * 10,000 daily free Workers AI neurons); GPT-OSS 20B: 120 RPD (~40k of 200k
 * daily free Groq tokens). */
export function labModelDailyCap(model: string): number {
  switch (model) {
    case 'gemini-3.5-flash-lite': return 300;
    case 'gemini-3.8-flash': return 20;
    case QWEN_LAB_MODEL: return 120;
    case GROQ_LAB_MODEL: return 120;
    default: return 20;
  }
}

export function unknownLabResult(model: string): LabModelResult {
  return {
    ok: false, code: 'timeout', model, modelVersion: null, responseId: null, status: null, text: null, payload: null,
    usage: { inputTokens: null, outputTokens: null, thinkingTokens: null, totalTokens: null, complete: false },
    latencyMs: 150_000, retryAfterMs: null,
  };
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeUsage(usage?: OpenAIUsage): GeminiUsage {
  const inputTokens = tokenCount(usage?.prompt_tokens);
  const outputTokens = tokenCount(usage?.completion_tokens);
  const rawThinking = usage?.completion_tokens_details?.reasoning_tokens;
  const thinkingTokens = usage ? (rawThinking === undefined ? 0 : tokenCount(rawThinking)) : null;
  const totalTokens = tokenCount(usage?.total_tokens);
  return {
    inputTokens, outputTokens, thinkingTokens, totalTokens,
    complete: inputTokens !== null && outputTokens !== null && thinkingTokens !== null && totalTokens !== null,
  };
}

function validPrompt(prompt: GeminiPrompt, timeoutMs: number): boolean {
  return Number.isSafeInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 150_000
    && Boolean(prompt.system.trim()) && Boolean(prompt.user.trim())
    && Boolean(prompt.jsonSchema) && typeof prompt.jsonSchema === 'object' && !Array.isArray(prompt.jsonSchema);
}

const GROQ_UNSUPPORTED_SCHEMA_KEYS = new Set([
  'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'multipleOf', 'minItems', 'maxItems', 'uniqueItems', 'pattern', 'format',
  'minProperties', 'maxProperties', 'patternProperties',
]);

/** Groq strict structured outputs reject or ignore value/length constraints;
 * strip unsupported keywords before dispatch while keeping local Zod checks. */
export function sanitizeGroqSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeGroqSchema);
  if (value !== null && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (GROQ_UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;
      clean[key] = sanitizeGroqSchema(entry);
    }
    return clean;
  }
  return value;
}

function parseJsonObject(value: unknown): { ok: true; payload: Record<string, unknown>; text: string } | { ok: false; text: string | null } {
  if (typeof value === 'string') {
    const cleaned = value
      .trim()
      .replace(/^<think>[\s\S]*?<\/think>\s*/i, '')
      .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
      .trim();
    const candidates = [cleaned];
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start && (start > 0 || end < cleaned.length - 1)) {
      candidates.push(cleaned.slice(start, end + 1));
    }
    for (const candidate of candidates) {
      try {
        const parsed: unknown = JSON.parse(candidate);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { ok: true, payload: parsed as Record<string, unknown>, text: value };
        }
      } catch { /* try next candidate */ }
    }
    return { ok: false, text: value || null };
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const text = JSON.stringify(value);
    return { ok: true, payload: value as Record<string, unknown>, text };
  }
  return { ok: false, text: null };
}

async function boundedBody(response: Response, signal: AbortSignal): Promise<string> {
  if (Number(response.headers.get('content-length')) > LAB_MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error('response_too_large');
  }
  if (!response.body) throw new Error('invalid_envelope');
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > LAB_MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('response_too_large');
      }
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

async function raceDeadline<T>(pending: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    const err = new Error('aborted');
    err.name = 'ProviderTimeout';
    throw err;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        const fail = () => {
          const err = new Error('Provider response deadline exceeded.');
          err.name = 'ProviderTimeout';
          reject(err);
        };
        timer = setTimeout(fail, timeoutMs);
        if (signal) {
          onAbort = fail;
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function classifyWorkersAIError(error: unknown): GeminiResult['code'] {
  const name = typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string' ? error.name : '';
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : '';
  const message = error instanceof Error ? error.message : '';
  const detail = `${name} ${code} ${message}`.toLowerCase();
  if (name === 'ProviderTimeout' || name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  if (/rate.?limit|too many requests|429|quota|10040/.test(detail)) return 'rate_limited';
  if (/\b401\b|\b403\b|auth|permission|forbidden/.test(detail)) return 'authentication';
  return 'provider_error';
}

function parseRetryAfter(header: string | null, now: number): number | null {
  if (!header) return null;
  const delay = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(delay) && delay >= 0 ? Math.min(delay, 86_400_000) : null;
}

async function runWorkersAILab(input: {
  env: Env; model: string; prompt: GeminiPrompt; timeoutMs: number; now: () => number; signal?: AbortSignal;
}): Promise<LabModelResult> {
  const started = input.now();
  const result: LabModelResult = {
    ok: false, code: 'missing_key', model: input.model, modelVersion: null, responseId: null, status: null,
    text: null, payload: null, usage: normalizeUsage(undefined), latencyMs: 0, retryAfterMs: null,
  };
  const finish = (code: GeminiResult['code']): LabModelResult => ({
    ...result, ok: code === 'ok', code, latencyMs: Math.max(0, input.now() - started),
  });
  if (!input.env.AI || typeof input.env.AI.run !== 'function') return finish('missing_key');
  if (!validPrompt(input.prompt, input.timeoutMs)) return finish('invalid_request');
  const maxTokens = Math.min(input.prompt.maxOutputTokens ?? 1024, 1024);
  const request = {
    messages: [
      { role: 'system', content: `${input.prompt.system}\nOutput JSON Schema: ${JSON.stringify(input.prompt.jsonSchema)}` },
      { role: 'user', content: `${input.prompt.user}\n/no_think` },
    ],
    max_tokens: maxTokens,
    temperature: 1,
  };
  try {
    const raw = (await raceDeadline(
      (input.env.AI.run as (model: string, body: unknown) => Promise<unknown>)(input.model, request),
      input.timeoutMs,
      input.signal,
    )) as ChatEnvelope | null | undefined;
    if (!raw || typeof raw !== 'object') return finish('invalid_envelope');
    result.usage = normalizeUsage(raw.usage);
    result.responseId = typeof raw.id === 'string' ? raw.id.slice(0, 240) : null;
    result.modelVersion = typeof raw.model === 'string' ? raw.model.slice(0, 160) : input.model;
    const choice = raw.choices?.[0];
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
    const content = choice?.message?.content ?? raw.response;
    if (typeof content === 'string' && content.length > 0) result.text = content;
    if (finishReason === 'length') return finish('truncated');
    if (finishReason === 'content_filter') return finish('blocked');
    const parsed = parseJsonObject(content);
    result.text = parsed.text;
    if (!parsed.ok) return finish('invalid_json');
    result.payload = parsed.payload;
    return finish('ok');
  } catch (error) {
    return finish(classifyWorkersAIError(error));
  }
}

async function runGroqLab(input: {
  env: Env; model: string; prompt: GeminiPrompt; timeoutMs: number; fetcher?: Fetcher; now: () => number; signal?: AbortSignal;
}): Promise<LabModelResult> {
  const started = input.now();
  const result: LabModelResult = {
    ok: false, code: 'missing_key', model: input.model, modelVersion: null, responseId: null, status: null,
    text: null, payload: null, usage: normalizeUsage(undefined), latencyMs: 0, retryAfterMs: null,
  };
  const finish = (code: GeminiResult['code']): LabModelResult => ({
    ...result, ok: code === 'ok', code, latencyMs: Math.max(0, input.now() - started),
  });
  const apiKey = input.env.GROQ_API_KEY?.trim();
  if (!apiKey) return finish('missing_key');
  if (!validPrompt(input.prompt, input.timeoutMs)) return finish('invalid_request');
  const maxTokens = Math.min(input.prompt.maxOutputTokens ?? 2048, 2048);
  const body = JSON.stringify({
    model: input.model,
    messages: [
      { role: 'system', content: input.prompt.system },
      { role: 'user', content: input.prompt.user },
    ],
    temperature: 1,
    reasoning_effort: 'low',
    max_completion_tokens: maxTokens,
    stream: false,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'lab_answer', strict: true, schema: sanitizeGroqSchema(input.prompt.jsonSchema) },
    },
  });
  const deadline = AbortSignal.timeout(input.timeoutMs);
  const signal = input.signal ? AbortSignal.any([deadline, input.signal]) : deadline;
  try {
    signal.throwIfAborted();
    const response = await (input.fetcher ?? fetch)(GROQ_ENDPOINT, {
      method: 'POST', redirect: 'manual', signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body,
    });
    result.status = response.status;
    result.retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), input.now());
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        return finish('authentication');
      }
      if (response.status === 429) {
        await response.body?.cancel().catch(() => {});
        return finish('rate_limited');
      }
      if (response.status === 400 || response.status === 422) {
        try {
          const text = await boundedBody(response, signal);
          const decoded = JSON.parse(text) as ChatEnvelope;
          result.usage = normalizeUsage(decoded?.usage ?? decoded?.x_groq?.usage ?? decoded?.error?.usage);
          const errCode = decoded?.error?.code;
          if (errCode === 'json_validate_failed' || response.status === 422) return finish('invalid_json');
        } catch {
          // HTTP status remains authoritative; never leak error bodies.
        }
        return finish('provider_error');
      }
      await response.body?.cancel().catch(() => {});
      return finish('provider_error');
    }
    const text = await boundedBody(response, signal);
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return finish('invalid_envelope'); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return finish('invalid_envelope');
    const data = raw as ChatEnvelope;
    result.usage = normalizeUsage(data.usage ?? data.x_groq?.usage);
    const responseId = data.x_groq?.id ?? data.id;
    result.responseId = typeof responseId === 'string' ? responseId.slice(0, 240) : null;
    result.modelVersion = typeof data.model === 'string' ? data.model.slice(0, 160) : input.model;
    const choice = data.choices?.[0];
    if (!choice) return finish('invalid_envelope');
    const content = choice.message?.content;
    if (typeof content === 'string' && content.length > 0) result.text = content;
    if (choice.finish_reason === 'length') return finish('truncated');
    if (choice.finish_reason === 'content_filter') return finish('blocked');
    const parsed = parseJsonObject(content);
    result.text = parsed.text;
    if (!parsed.ok) return finish('invalid_json');
    result.payload = parsed.payload;
    return finish('ok');
  } catch (error) {
    if (signal.aborted) return finish('timeout');
    if (error instanceof Error && error.message === 'response_too_large') return finish('response_too_large');
    return finish('network_error');
  }
}

/** Routes a Lab prompt to its configured provider while normalizing output,
 * token usage and error codes into the shared receipt contract. */
export async function runLabModel(input: {
  env: Env;
  model: string;
  prompt: GeminiPrompt;
  timeoutMs?: number;
  fetcher?: Fetcher;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<LabModelResult> {
  if (isGeminiModel(input.model)) {
    return runGemini({
      apiKey: input.env.GEMINI_API_KEY,
      prompt: input.prompt,
      model: input.model,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.fetcher ? { fetcher: input.fetcher } : {}),
      ...(input.now ? { now: input.now } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }
  const now = input.now ?? Date.now;
  const timeoutMs = input.timeoutMs ?? LAB_DEFAULT_TIMEOUT_MS;
  if (input.model === QWEN_LAB_MODEL) {
    return runWorkersAILab({
      env: input.env, model: input.model, prompt: input.prompt, timeoutMs, now,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }
  if (input.model === GROQ_LAB_MODEL) {
    return runGroqLab({
      env: input.env, model: input.model, prompt: input.prompt, timeoutMs, now,
      ...(input.fetcher ? { fetcher: input.fetcher } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }
  return {
    ok: false, code: 'invalid_request', model: input.model, modelVersion: null, responseId: null, status: null,
    text: null, payload: null, usage: normalizeUsage(undefined), latencyMs: 0, retryAfterMs: null,
  };
}
