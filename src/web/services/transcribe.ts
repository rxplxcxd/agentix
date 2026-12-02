/**
 * Transkription einer Audioaufnahme über kostenlose Anbieter, die Browser-Aufrufe erlauben (CORS in der CI gemessen):
 *  1. Groq Whisper (whisper-large-v3-turbo) – OpenAI-kompatibler Endpunkt /audio/transcriptions
 *  2. Google Gemini (Audio als Eingabe, wörtliche Abschrift)
 * Schlüssel kommen aus dem entsperrten Tresor; die Aufnahme verlässt das Gerät nur zum gewählten Anbieter.
 */
import { providerTemplate } from '../../core/providers/registry';
import type { ProviderConfig } from '../../core/types';
import { providers, secrets } from '../state';

export interface SttProvider { id: 'groq' | 'gemini'; label: string; provider: ProviderConfig; key: string; baseUrl: string }

/** Verfügbare Transkriptionsdienste in Reihenfolge der Eignung. */
export function sttProviders(): SttProvider[] {
  const list: SttProvider[] = [];
  for (const templateId of ['groq', 'gemini'] as const) {
    const provider = providers.value.find((item) => item.templateId === templateId && item.enabled !== false);
    const key = provider ? secrets.value?.[provider.secretName ?? ''] : null;
    if (!provider || !key) continue;
    const template = providerTemplate(templateId);
    list.push({ id: templateId, label: template?.label ?? templateId, provider, key, baseUrl: (provider.baseUrl || template?.baseUrl || '').replace(/\/$/, '') });
  }
  return list;
}

export class TranscribeError extends Error {
  constructor(message: string, public kind: 'network' | 'auth' | 'quota' | 'empty' | 'format' | 'provider' | 'timeout' | 'unavailable') { super(message); }
}

const extension = (type: string) => (type.includes('mp4') || type.includes('aac') || type.includes('m4a') ? 'm4a' : type.includes('ogg') ? 'ogg' : type.includes('wav') ? 'wav' : 'webm');

async function blobToBase64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function classify(status: number, text: string): TranscribeError {
  if (status === 401 || status === 403) return new TranscribeError('Schlüssel des Transkriptionsdienstes abgelehnt – unter „KI einrichten“ prüfen.', 'auth');
  if (status === 429) return new TranscribeError('Limit des Transkriptionsdienstes erreicht – später erneut versuchen.', 'quota');
  if (status === 400 || status === 415) return new TranscribeError(`Audioformat wurde abgelehnt (${text.slice(0, 120)}).`, 'format');
  if (status >= 500) return new TranscribeError(`Transkriptionsdienst gerade gestört (HTTP ${status}).`, 'unavailable');
  return new TranscribeError(`Transkription fehlgeschlagen (HTTP ${status}).`, 'provider');
}

async function groq(audio: Blob, service: SttProvider, language: string, signal: AbortSignal) {
  const form = new FormData();
  form.append('file', new File([audio], `diktat.${extension(audio.type)}`, { type: audio.type || 'audio/webm' }));
  form.append('model', 'whisper-large-v3-turbo');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  if (language) form.append('language', language);
  const response = await fetch(`${service.baseUrl}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${service.key}` }, body: form, signal });
  const body = await response.text();
  if (!response.ok) throw classify(response.status, body);
  return String((JSON.parse(body) as { text?: string }).text ?? '').trim();
}

async function gemini(audio: Blob, service: SttProvider, language: string, signal: AbortSignal) {
  const model = 'gemini-2.5-flash';
  const payload = { contents: [{ role: 'user', parts: [{ inlineData: { mimeType: (audio.type || 'audio/webm').split(';')[0], data: await blobToBase64(audio) } }, { text: `Schreibe genau ab, was gesprochen wird (Sprache: ${language || 'automatisch'}). Gib nur den gesprochenen Text aus, ohne Anführungszeichen, ohne Kommentar. Ist nichts zu verstehen, gib eine leere Antwort.` }] }], generationConfig: { temperature: 0 } };
  const response = await fetch(`${service.baseUrl}/models/${model}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': service.key }, body: JSON.stringify(payload), signal });
  const body = await response.text();
  if (!response.ok) throw classify(response.status, body);
  const data = JSON.parse(body) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return (data.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('').trim();
}

/** Transkribiert mit dem ersten funktionierenden Dienst; Netzwerk- und Limitfehler versuchen den nächsten. */
export async function transcribe(audio: Blob, options: { language?: string; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ text: string; via: string }> {
  const services = sttProviders();
  if (!services.length) throw new TranscribeError('Für das Diktat wird ein kostenloser Transkriptionsdienst gebraucht: Groq- oder Gemini-Schlüssel unter „KI einrichten“ hinterlegen und den Tresor entsperren.', 'provider');
  if (audio.size < 1200) throw new TranscribeError('Die Aufnahme ist leer – nichts aufgenommen.', 'empty');
  const language = (options.language ?? 'de').slice(0, 2);
  const errors: TranscribeError[] = [];
  for (const service of services) {
    const signal = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(options.timeoutMs ?? 45_000)]);
    try {
      const text = service.id === 'groq' ? await groq(audio, service, language, signal) : await gemini(audio, service, language, signal);
      return { text, via: service.label };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const wrapped = error instanceof TranscribeError ? error : (error as Error)?.name === 'TimeoutError' ? new TranscribeError('Transkription dauerte zu lange.', 'timeout') : new TranscribeError('Keine Verbindung zum Transkriptionsdienst.', 'network');
      errors.push(wrapped);
      if (wrapped.kind === 'format' || wrapped.kind === 'empty') break;
    }
  }
  throw errors.at(-1)!;
}
