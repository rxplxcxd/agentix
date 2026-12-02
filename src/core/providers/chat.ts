import { isOpenAIReasoning } from '../budget';
import type { RateLimitSnapshot } from '../types';
import type { ProviderTemplate } from './registry';

export interface ToolSchema { name: string; description: string; parameters: Record<string, unknown> }
export interface ToolCall { id: string; name: string; arguments: Record<string, unknown> }
export interface ChatMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
  images?: Array<{ mime: string; base64: string }>;
  /** Anbieterspezifische Rohdaten (z. B. Gemini thoughtSignature), werden unverändert zurückgespielt. */
  providerData?: unknown;
}
export interface ChatRequest {
  model: string;
  messages: ChatMsg[];
  tools?: ToolSchema[];
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  stream?: boolean;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface ChatUsage { inputTokens: number; outputTokens: number; cachedTokens: number; reasoningTokens: number; reported: boolean }
export interface ChatResponse { text: string; toolCalls: ToolCall[]; usage: ChatUsage; finishReason: string | null; rateLimit: RateLimitSnapshot | null; providerData?: unknown; latencyMs: number; /** Tatsächlich gesendete Bytes des Request-Bodys (gemessen). */ requestBytes?: number }
export interface Endpoint { template: ProviderTemplate; baseUrl: string; apiKey: string | null; extraHeaders?: Record<string, string> }

export type ProviderErrorKind = 'rate-limit' | 'quota' | 'auth' | 'bad-request' | 'not-found' | 'server' | 'network' | 'timeout' | 'blocked' | 'unsupported' | 'too-large';
export class ProviderError extends Error {
  /** Vom Anbieter genannte Token-Grenze pro Minute bzw. Anfrage (z. B. Groq „TPM: Limit 8000“). */
  tokenLimit: number | null = null;
  constructor(message: string, public kind: ProviderErrorKind, public status: number | null = null, public retryAfterMs: number | null = null, public rateLimit: RateLimitSnapshot | null = null) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Parst Dauerangaben wie "1m30.5s", "45ms", "2h", "12" (Sekunden) oder Epoch-Zeitstempel. */
export function parseResetValue(raw: string | null, nowMs = Date.now()): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (/^\d{12,}$/.test(value)) return new Date(Number(value)).toISOString(); // Epoch ms
  if (/^\d{10}$/.test(value)) return new Date(Number(value) * 1000).toISOString(); // Epoch s
  if (/^\d+(\.\d+)?$/.test(value)) return new Date(nowMs + Number(value) * 1000).toISOString();
  const pattern = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0; let matched = false; let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) {
    matched = true;
    const amount = Number(match[1]);
    total += match[2] === 'ms' ? amount : match[2] === 's' ? amount * 1000 : match[2] === 'm' ? amount * 60_000 : amount * 3_600_000;
  }
  if (matched) return new Date(nowMs + total).toISOString();
  const date = Date.parse(value);
  return Number.isFinite(date) ? new Date(date).toISOString() : null;
}

export function parseRateLimitHeaders(headers: Headers, nowMs = Date.now()): RateLimitSnapshot | null {
  const num = (name: string) => { const raw = headers.get(name); if (raw == null || raw === '') return null; const value = Number(raw); return Number.isFinite(value) ? value : null; };
  const limitRequests = num('x-ratelimit-limit-requests') ?? num('x-ratelimit-limit');
  const remainingRequests = num('x-ratelimit-remaining-requests') ?? num('x-ratelimit-remaining');
  const limitTokens = num('x-ratelimit-limit-tokens');
  const remainingTokens = num('x-ratelimit-remaining-tokens');
  if (limitRequests == null && remainingRequests == null && limitTokens == null && remainingTokens == null) return null;
  const resetRequestsAt = parseResetValue(headers.get('x-ratelimit-reset-requests') ?? headers.get('x-ratelimit-reset'), nowMs);
  const resetTokensAt = parseResetValue(headers.get('x-ratelimit-reset-tokens'), nowMs);
  // Groq meldet in *-requests das Tageslimit (RPD), OpenAI-Stil meist Minutenwerte; ohne Beleg bleibt das Fenster offen.
  let window: RateLimitSnapshot['window'] = 'unknown';
  if (resetRequestsAt) {
    const delta = Date.parse(resetRequestsAt) - nowMs;
    window = delta > 3 * 60_000 ? 'day' : 'minute';
  }
  return { at: new Date(nowMs).toISOString(), limitRequests, remainingRequests, resetRequestsAt, limitTokens, remainingTokens, resetTokensAt, window };
}

function classify(status: number, text: string): ProviderErrorKind {
  const lower = text.toLowerCase();
  // Anfrage größer als das Token-Limit (Groq 413 „Request too large … TPM: Limit 8000, Requested 11598“).
  if (status === 413 || /request too large|reduce your message size|requested \d+.*limit|tokens per minute.*requested/.test(lower) && !/please try again in/.test(lower)) return 'too-large';
  if (status === 429) {
    // Gemini: „limit: 0“ für ein Modell = im kostenlosen Kontingent gar nicht enthalten.
    if (/free_tier[^\n]*limit: 0\b|limit: 0, model/.test(lower)) return 'unsupported';
    if (/perday|per day|daily|rpd|requests per day/.test(lower)) return 'quota';
    if (/perminute|per minute|rpm|tpm|itpm|retry in|try again in/.test(lower)) return 'rate-limit';
    return /quota|exhausted|credits/.test(lower) ? 'quota' : 'rate-limit';
  }
  if (status === 401 || status === 403) return /quota|rate.?limit|exhausted/.test(lower) ? 'quota' : 'auth';
  if (status === 402) return 'quota';
  if (status === 404) return 'not-found';
  if (status >= 500) return 'server';
  return 'bad-request';
}

/** „Please retry in 33.5s“ (Gemini), „Please try again in 1m2.5s“ (Groq) → Millisekunden. */
export function retryHintMs(text: string): number | null {
  const match = /(?:retry in|try again in)\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/i.exec(text);
  if (!match) return null;
  let total = 0; const pattern = /(\d+(?:\.\d+)?)(ms|h|m|s)/g; let part: RegExpExecArray | null;
  while ((part = pattern.exec(match[1]))) total += Number(part[1]) * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as Record<string, number>)[part[2]];
  return Math.round(total);
}

/** „Limit 8000, Requested 11598“ → 8000 (Token-Grenze pro Minute bzw. Anfrage). */
export function tokenLimitHint(text: string): number | null {
  const match = /(?:tokens? per minute|tpm|itpm|tokens)[^\n]{0,40}?limit[:\s]+(\d{3,8})/i.exec(text) ?? /limit[:\s]+(\d{3,8}),\s*requested/i.exec(text);
  return match ? Number(match[1]) : null;
}

async function httpJson(url: string, init: RequestInit, timeoutMs: number, external?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const abort = () => controller.abort(external?.reason);
  external?.addEventListener('abort', abort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted && !external?.aborted) throw new ProviderError(`Zeitüberschreitung nach ${Math.round(timeoutMs / 1000)} s.`, 'timeout');
    if (external?.aborted) throw new ProviderError('Abgebrochen.', 'blocked');
    throw new ProviderError(`Netzwerkfehler: ${error instanceof Error ? error.message : String(error)}`, 'network');
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', abort);
  }
}

async function failFromResponse(response: Response, rateLimit: RateLimitSnapshot | null): Promise<never> {
  throw providerErrorFrom(response.status, await response.text().catch(() => ''), response.headers, rateLimit);
}

/** Baut aus Status, Antworttext und Headern einen eingeordneten ProviderError (rein, testbar). */
export function providerErrorFrom(status: number, body: string, headers: Headers, rateLimit: RateLimitSnapshot | null = null): ProviderError {
  let message = body;
  let details = '';
  let detailRetryMs: number | null = null;
  try {
    const parsed = JSON.parse(body);
    message = parsed.error?.message ?? parsed.message ?? parsed.error ?? body;
    // Google: strukturierte Angaben (QuotaFailure.quotaId wie „…PerMinute…FreeTier“, RetryInfo.retryDelay „33s“).
    for (const item of Array.isArray(parsed.error?.details) ? parsed.error.details : []) {
      for (const violation of item?.violations ?? []) if (violation?.quotaId) details += ` [quota: ${violation.quotaId}${violation.quotaValue != null ? `, limit ${violation.quotaValue}` : ''}]`;
      if (typeof item?.retryDelay === 'string') detailRetryMs = Math.round(parseFloat(item.retryDelay) * 1000) || null;
    }
  } catch { /* Rohtext behalten */ }
  const text = `${typeof message === 'string' ? message : JSON.stringify(message)}${details}`;
  const retryAfter = headers.get('retry-after');
  const headerRetryMs = retryAfter ? (Number.isFinite(Number(retryAfter)) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now())) : null;
  const retryMs = headerRetryMs ?? detailRetryMs ?? retryHintMs(text);
  const kind = classify(status, text);
  const error = new ProviderError(`HTTP ${status}: ${text.slice(0, 500)}`, kind, status, retryMs, rateLimit);
  error.tokenLimit = tokenLimitHint(text) ?? (kind === 'too-large' ? rateLimit?.limitTokens ?? null : null);
  return error;
}

function parseArgs(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object') return value as Record<string, unknown>;
  if (typeof value !== 'string' || !value.trim()) return {};
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : { value: parsed }; } catch { return { _raw: value }; }
}

function toOpenAIMessages(messages: ChatMsg[]) {
  return messages.map((message) => {
    if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    if (message.role === 'assistant') return { role: 'assistant', content: message.content || (message.toolCalls?.length ? null : ''), ...(message.toolCalls?.length ? { tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) } })) } : {}) };
    if (message.images?.length) return { role: message.role, content: [{ type: 'text', text: message.content }, ...message.images.map((image) => ({ type: 'image_url', image_url: { url: `data:${image.mime};base64,${image.base64}` } }))] };
    return { role: message.role, content: message.content };
  });
}

export async function chatOpenAICompatible(endpoint: Endpoint, request: ChatRequest): Promise<ChatResponse> {
  const started = Date.now();
  let bodyText = '';
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(endpoint.extraHeaders ?? {}) };
  if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;
  const stream = Boolean(request.stream && request.onDelta);
  const body: Record<string, unknown> = {
    model: request.model,
    messages: toOpenAIMessages(request.messages),
    ...(request.tools?.length ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })), tool_choice: 'auto' } : {}),
    // OpenAI: max_completion_tokens; Reasoning-Modelle (o*, gpt-5) lehnen temperature ab und nehmen reasoning_effort.
    ...(request.maxTokens ? (endpoint.template.id === 'openai' ? { max_completion_tokens: request.maxTokens } : { max_tokens: request.maxTokens }) : {}),
    ...(request.temperature != null && !(endpoint.template.id === 'openai' && isOpenAIReasoning(request.model)) ? { temperature: request.temperature } : {}),
    ...(request.reasoningEffort && endpoint.template.id === 'openai' && isOpenAIReasoning(request.model) ? { reasoning_effort: request.reasoningEffort } : {}),
    ...(request.reasoningEffort && endpoint.template.id === 'openrouter' ? { reasoning: { effort: request.reasoningEffort } } : {}),
    stream,
    ...(stream && endpoint.template.id !== 'github-models' ? { stream_options: { include_usage: true } } : {}),
  };
  const response = await httpJson(`${endpoint.baseUrl}/chat/completions`, { method: 'POST', headers, body: (bodyText = JSON.stringify(body)) }, request.timeoutMs ?? 240_000, request.signal);
  const rateLimit = parseRateLimitHeaders(response.headers);
  if (!response.ok) await failFromResponse(response, rateLimit);
  if (!stream) {
    const data = await response.json();
    const message = data.choices?.[0]?.message;
    if (!message) throw new ProviderError('Anbieter hat keine Antwort geliefert.', 'server', response.status, null, rateLimit);
    return {
      text: typeof message.content === 'string' ? message.content : Array.isArray(message.content) ? message.content.map((part: { text?: string }) => part.text ?? '').join('') : '',
      toolCalls: (message.tool_calls ?? []).map((call: { id?: string; function: { name: string; arguments: unknown } }, index: number) => ({ id: call.id || `call_${started}_${index}`, name: call.function.name, arguments: parseArgs(call.function.arguments) })),
      usage: usageFromOpenAI(data.usage), finishReason: data.choices?.[0]?.finish_reason ?? null, rateLimit, latencyMs: Date.now() - started, requestBytes: bodyText.length,
    };
  }
  // Server-Sent Events: echte Token-Deltas
  const reader = response.body!.getReader(); const decoder = new TextDecoder();
  let buffer = ''; let text = ''; let usage: ChatUsage = usageFromOpenAI(null); let finishReason: string | null = null;
  const calls = new Map<number, { id: string; name: string; args: string }>();
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const lines = buffer.split('\n'); buffer = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;
      let chunk: any; try { chunk = JSON.parse(payload); } catch { continue; }
      if (chunk.error) throw new ProviderError(String(chunk.error.message ?? chunk.error), classify(Number(chunk.error.code) || 500, String(chunk.error.message ?? '')), null, null, rateLimit);
      if (chunk.usage) usage = usageFromOpenAI(chunk.usage);
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta ?? {};
      if (typeof delta.content === 'string' && delta.content) { text += delta.content; request.onDelta?.(delta.content); }
      for (const call of delta.tool_calls ?? []) {
        const index = call.index ?? 0;
        const entry = calls.get(index) ?? { id: call.id ?? `call_${started}_${index}`, name: '', args: '' };
        if (call.id) entry.id = call.id;
        if (call.function?.name) entry.name += call.function.name;
        if (call.function?.arguments) entry.args += call.function.arguments;
        calls.set(index, entry);
      }
    }
    if (done) break;
  }
  return { text, toolCalls: [...calls.values()].filter((call) => call.name).map((call) => ({ id: call.id, name: call.name, arguments: parseArgs(call.args) })), usage, finishReason, rateLimit, latencyMs: Date.now() - started, requestBytes: bodyText.length };
}

function usageFromOpenAI(raw: any): ChatUsage {
  if (!raw) return { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, reported: false };
  return {
    inputTokens: Number(raw.prompt_tokens ?? raw.input_tokens ?? 0),
    outputTokens: Number(raw.completion_tokens ?? raw.output_tokens ?? 0),
    cachedTokens: Number(raw.prompt_tokens_details?.cached_tokens ?? 0),
    reasoningTokens: Number(raw.completion_tokens_details?.reasoning_tokens ?? 0),
    reported: true,
  };
}

/** Gemini akzeptiert nur eine OpenAPI-Teilmenge im Schema. */
/**
 * JSON-Schema → Gemini-Schema: entfernt nicht unterstützte Schlüsselwörter – aber nur Schlüsselwörter, nie Parameter.
 * (Früher fielen Parameter namens „pattern“ oder „default“ mit heraus, während „required“ sie weiter nannte → HTTP 400.)
 */
const GEMINI_DROP = new Set(['additionalProperties', '$schema', 'default', 'examples', 'minLength', 'maxLength', 'pattern', '$id', '$ref', '$defs', 'definitions', 'title', 'const', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'uniqueItems', 'minItems', 'maxItems', 'patternProperties', 'propertyNames', 'readOnly', 'writeOnly', 'deprecated', 'contentEncoding', 'contentMediaType']);
export function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const source = schema as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (GEMINI_DROP.has(key)) continue;
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      result.properties = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, child]) => [name, geminiSchema(child)]));
      continue;
    }
    if (key === 'type' && Array.isArray(value)) {
      // ["string","null"] → "string" + nullable
      const types = value.filter((item) => item !== 'null');
      result.type = types[0] ?? 'string';
      if (types.length !== value.length) result.nullable = true;
      continue;
    }
    result[key] = geminiSchema(value);
  }
  // „required“ darf nur vorhandene Eigenschaften nennen
  if (Array.isArray(result.required)) {
    const props = (result.properties ?? {}) as Record<string, unknown>;
    const required = (result.required as unknown[]).filter((name): name is string => typeof name === 'string' && name in props);
    if (required.length) result.required = required; else delete result.required;
  }
  if (result.type === 'object' && result.properties && !Object.keys(result.properties as object).length) delete result.properties;
  return result;
}

function toGeminiContents(messages: ChatMsg[]) {
  const contents: Array<{ role: string; parts: unknown[] }> = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'assistant') {
      const raw = message.providerData as { parts?: unknown[] } | undefined;
      if (raw?.parts?.length) { contents.push({ role: 'model', parts: raw.parts }); continue; }
      const parts: unknown[] = [];
      if (message.content) parts.push({ text: message.content });
      for (const call of message.toolCalls ?? []) parts.push({ functionCall: { name: call.name, args: call.arguments ?? {} } });
      contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] });
      continue;
    }
    if (message.role === 'tool') {
      let response: unknown; try { response = JSON.parse(message.content); } catch { response = { result: message.content }; }
      const part = { functionResponse: { name: message.name ?? 'tool', response: response && typeof response === 'object' && !Array.isArray(response) ? response : { result: response } } };
      const last = contents.at(-1);
      if (last?.role === 'user' && last.parts.every((item) => typeof item === 'object' && item !== null && 'functionResponse' in item)) last.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
      continue;
    }
    contents.push({ role: 'user', parts: [{ text: message.content }, ...(message.images ?? []).map((image) => ({ inlineData: { mimeType: image.mime, data: image.base64 } }))] });
  }
  return contents;
}

export async function chatGemini(endpoint: Endpoint, request: ChatRequest): Promise<ChatResponse> {
  const started = Date.now();
  let bodyText = '';
  const system = request.messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
  const thinkingBudget = request.reasoningEffort === 'high' ? 8192 : request.reasoningEffort === 'medium' ? 2048 : undefined;
  const payload = {
    contents: toGeminiContents(request.messages),
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    generationConfig: { temperature: request.temperature ?? 0.4, ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}), ...(thinkingBudget ? { thinkingConfig: { thinkingBudget } } : {}) },
    ...(request.tools?.length ? { tools: [{ functionDeclarations: request.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: geminiSchema(tool.parameters) })) }], toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } : {}),
  };
  const stream = Boolean(request.stream && request.onDelta);
  const url = `${endpoint.baseUrl}/models/${encodeURIComponent(request.model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
  const response = await httpJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': endpoint.apiKey ?? '' }, body: (bodyText = JSON.stringify(payload)) }, request.timeoutMs ?? 240_000, request.signal);
  if (!response.ok) await failFromResponse(response, null);
  const chunks: any[] = [];
  if (stream) {
    const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      const lines = buffer.split('\n'); buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        try {
          const chunk = JSON.parse(line.slice(5));
          chunks.push(chunk);
          const delta = (chunk.candidates?.[0]?.content?.parts ?? []).filter((part: any) => part.text && !part.thought).map((part: any) => part.text).join('');
          if (delta) request.onDelta?.(delta);
        } catch { /* unvollständige Zeile ignorieren */ }
      }
      if (done) break;
    }
  } else chunks.push(await response.json());
  const parts = chunks.flatMap((chunk) => chunk.candidates?.[0]?.content?.parts ?? []);
  const meta = chunks.map((chunk) => chunk.usageMetadata).filter(Boolean).at(-1);
  const text = parts.filter((part: any) => part.text && !part.thought).map((part: any) => part.text).join('');
  const toolCalls = parts.filter((part: any) => part.functionCall).map((part: any, index: number) => ({ id: `gemini_${started}_${index}`, name: part.functionCall.name, arguments: part.functionCall.args ?? {} }));
  return {
    text, toolCalls, providerData: { parts },
    usage: meta ? { inputTokens: meta.promptTokenCount ?? 0, outputTokens: meta.candidatesTokenCount ?? 0, cachedTokens: meta.cachedContentTokenCount ?? 0, reasoningTokens: meta.thoughtsTokenCount ?? 0, reported: true } : { inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, reported: false },
    finishReason: chunks.at(-1)?.candidates?.[0]?.finishReason ?? null, rateLimit: null, latencyMs: Date.now() - started, requestBytes: bodyText.length,
  };
}

export function chat(endpoint: Endpoint, request: ChatRequest): Promise<ChatResponse> {
  return endpoint.template.kind === 'gemini' ? chatGemini(endpoint, request) : chatOpenAICompatible(endpoint, request);
}

export interface ListedModel { id: string; label: string; contextWindow: number | null; description: string | null; pricing: { inputPerMTok: number | null; outputPerMTok: number | null } | null; capabilities: string[]; rateLimitTier?: string | null; heuristicCaps?: string[] }

/** Modellfamilien mit dokumentiertem Tool Calling – nur Schätzung, wird durch den Tool-Test bestätigt oder widerlegt. */
const TOOL_FAMILIES = /gpt-oss|llama-3\.[13]|llama-4|qwen-?3|qwen2\.5|kimi|glm-4\.[5-9]|mistral|mixtral|magistral|codestral|devstral|command-[ar]|deepseek-(v3|chat)|hermes|granite-3|nemotron|gemma-?3|gemma-?4/i;

/** Gehört die Modell-ID zu einer Familie mit dokumentiertem Tool Calling? (Schätzung) */
export function likelyToolModel(id: string) { return TOOL_FAMILIES.test(id) && !/embed|tts|whisper|image|vision-only|guard/i.test(id); }

/** Fähigkeiten aus OpenRouter-artigen Metadaten (supported_parameters, Modalitäten). */
export function capsFromOpenRouterStyle(item: any): { caps: string[]; heuristic: string[] } {
  const params: string[] = item.supported_parameters ?? [];
  const input: string[] = item.architecture?.input_modalities ?? [];
  const output: string[] = item.architecture?.output_modalities ?? [];
  const caps = ['chat'];
  if (params.includes('tools')) caps.push('tools');
  if (params.includes('reasoning') || params.includes('include_reasoning')) caps.push('reasoning');
  if (params.includes('structured_outputs') || params.includes('response_format')) caps.push('json');
  if (params.includes('web_search_options')) caps.push('web-search');
  if (input.includes('image')) caps.push('vision');
  if (input.includes('audio')) caps.push('audio-input');
  if (input.includes('video')) caps.push('video-input');
  if (output.includes('image')) caps.push('image-generation');
  if (output.includes('image') && input.includes('image')) caps.push('image-editing');
  if (output.includes('audio')) caps.push('audio-output');
  const heuristic: string[] = [];
  if (!params.length && TOOL_FAMILIES.test(String(item.id ?? ''))) { caps.push('tools'); heuristic.push('tools'); }
  if (/coder|codestral|devstral|code/i.test(String(item.id ?? ''))) { caps.push('code'); heuristic.push('code'); }
  if (/embed/i.test(String(item.id ?? ''))) caps.push('embeddings');
  return { caps: [...new Set(caps)], heuristic };
}

/** Gemini: Fähigkeiten nach Modellfamilie (Gemini-Doku); Bild-/Sprachmodelle ohne Tool Calling. */
function geminiCaps(name: string, thinking: boolean): { capabilities: string[]; heuristicCaps: string[] } {
  const id = name.toLowerCase();
  if (/image/.test(id)) return { capabilities: ['chat', 'vision', 'image-generation', 'image-editing'], heuristicCaps: ['image-generation', 'image-editing'] };
  if (/tts/.test(id)) return { capabilities: ['audio-output'], heuristicCaps: ['audio-output'] };
  if (/embedding/.test(id)) return { capabilities: ['embeddings'], heuristicCaps: [] };
  const caps = ['chat', 'tools', 'streaming', 'json', 'vision', 'audio-input', 'video-input', ...(thinking ? ['reasoning'] : [])];
  return { capabilities: caps, heuristicCaps: ['vision', 'audio-input', 'video-input'] };
}

/** Liest die echte Modellliste eines Providers. */
export async function listModels(endpoint: Endpoint, signal?: AbortSignal): Promise<ListedModel[]> {
  if (endpoint.template.kind === 'gemini') {
    const response = await httpJson(`${endpoint.baseUrl}/models?pageSize=200`, { headers: { 'x-goog-api-key': endpoint.apiKey ?? '' } }, 30_000, signal);
    if (!response.ok) await failFromResponse(response, null);
    const data = await response.json();
    return (data.models ?? []).filter((item: any) => (item.supportedGenerationMethods ?? []).includes('generateContent')).map((item: any) => ({
      id: String(item.name).replace(/^models\//, ''), label: item.displayName ?? item.name, contextWindow: item.inputTokenLimit ?? null, description: item.description ?? null, pricing: null,
      ...geminiCaps(String(item.name), Boolean(item.thinking)),
    }));
  }
  if (endpoint.template.id === 'github-models') {
    const response = await httpJson('https://models.github.ai/catalog/models', { headers: endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}`, Accept: 'application/vnd.github+json' } : {} }, 30_000, signal);
    if (!response.ok) await failFromResponse(response, null);
    const data = await response.json();
    return (Array.isArray(data) ? data : []).map((item: any) => ({
      id: item.id, label: item.name ?? item.id, contextWindow: item.limits?.max_input_tokens ?? null, description: item.summary ?? null, pricing: null, rateLimitTier: item.rate_limit_tier ?? null,
      capabilities: ['chat', ...((item.capabilities ?? []) as string[]).map((cap) => (cap === 'tool-calling' ? 'tools' : cap)), ...((item.supported_input_modalities ?? []).includes('image') ? ['vision'] : [])],
    }));
  }
  const headers: Record<string, string> = {};
  if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;
  const response = await httpJson(`${endpoint.baseUrl}/models`, { headers }, 30_000, signal);
  if (!response.ok) await failFromResponse(response, null);
  const data = await response.json();
  return (data.data ?? data.models ?? []).map((item: any) => {
    const prompt = item.pricing?.prompt != null ? Number(item.pricing.prompt) * 1_000_000 : null;
    const completion = item.pricing?.completion != null ? Number(item.pricing.completion) * 1_000_000 : null;
    const params: string[] = item.supported_parameters ?? [];
    void params;
    const { caps, heuristic } = capsFromOpenRouterStyle(item);
    return {
      id: item.id ?? item.name, label: item.name ?? item.id, contextWindow: item.context_length ?? item.context_window ?? item.max_model_len ?? null, description: item.description ?? null,
      pricing: prompt != null || completion != null ? { inputPerMTok: prompt, outputPerMTok: completion } : null,
      capabilities: caps, heuristicCaps: heuristic,
    };
  });
}

/** OpenRouter-Kontostatus über den dokumentierten Endpunkt GET /api/v1/key. */
export async function openRouterKeyStatus(apiKey: string, signal?: AbortSignal) {
  const response = await httpJson('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${apiKey}` } }, 20_000, signal);
  if (!response.ok) await failFromResponse(response, null);
  const data = (await response.json()).data ?? {};
  return { usage: data.usage ?? null, limit: data.limit ?? null, limitRemaining: data.limit_remaining ?? null, isFreeTier: data.is_free_tier ?? null };
}
