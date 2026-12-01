/**
 * Standardisierte Modelltests mit minimalem Kontingentverbrauch (je Test eine sehr kurze Anfrage).
 * Ein erfolgreicher Text-Test beweist kein Tool Calling – jede Fähigkeit wird einzeln geprüft und mit
 * Quelle „tested“ im Modell vermerkt.
 */
import { chat, ProviderError, type Endpoint } from './providers/chat';
import type { ModelCapability, ModelRecord, ModelTestId } from './types';

export interface TestResult { id: ModelTestId; ok: boolean; ms: number | null; message: string; skipped?: boolean }

/** 8×8 rotes PNG für den Bildverständnis-Test. */
const RED_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQKAD0bP8EKa/Q9AAAAAElFTkSuQmCC';

export const TEST_LABEL: Record<ModelTestId, string> = { reachable: 'Erreichbar', text: 'Textantwort', streaming: 'Streaming', tools: 'Tool Calling', json: 'JSON-Ausgabe', vision: 'Bildverständnis' };

export async function runModelTests(endpoint: Endpoint, model: ModelRecord, options: { which?: ModelTestId[]; signal?: AbortSignal; call?: typeof chat } = {}): Promise<TestResult[]> {
  const call = options.call ?? chat;
  const which = options.which ?? ['text', 'streaming', 'tools', 'json', ...(model.capabilities.includes('vision') ? ['vision' as const] : [])];
  const results: TestResult[] = [];
  const timed = async (id: ModelTestId, fn: () => Promise<string | null>) => {
    const started = Date.now();
    try { const problem = await fn(); results.push({ id, ok: problem === null, ms: Date.now() - started, message: problem ?? 'bestanden' }); }
    catch (error) { results.push({ id, ok: false, ms: Date.now() - started, message: error instanceof Error ? error.message.slice(0, 300) : String(error) }); if (error instanceof ProviderError && ['auth', 'quota', 'rate-limit', 'not-found', 'network'].includes(error.kind)) throw Object.assign(new Error('abort'), { results }); }
  };
  try {
    if (which.includes('text') || which.includes('reachable')) {
      await timed('text', async () => { const r = await call(endpoint, { model: model.modelId, messages: [{ role: 'user', content: 'Antworte nur mit: OK' }], maxTokens: 16, temperature: 0, signal: options.signal }); return /ok/i.test(r.text) ? null : `Unerwartete Antwort: „${r.text.slice(0, 60)}“`; });
      results.unshift({ id: 'reachable', ok: results.at(-1)!.ok || !/Netzwerk|Zeitüberschreitung/.test(results.at(-1)!.message), ms: results.at(-1)!.ms, message: results.at(-1)!.ok ? 'API antwortet' : results.at(-1)!.message });
    }
    if (which.includes('streaming')) {
      await timed('streaming', async () => { let deltas = 0; await call(endpoint, { model: model.modelId, messages: [{ role: 'user', content: 'Zähle von 1 bis 5.' }], maxTokens: 40, temperature: 0, stream: true, onDelta: () => { deltas += 1; }, signal: options.signal }); return deltas > 0 ? null : 'Keine gestreamten Teilantworten erhalten.'; });
    }
    if (which.includes('tools')) {
      await timed('tools', async () => {
        const r = await call(endpoint, { model: model.modelId, messages: [{ role: 'user', content: 'Rufe das Werkzeug get_time mit zone="UTC" auf. Antworte nicht mit Text.' }], tools: [{ name: 'get_time', description: 'Liefert die aktuelle Uhrzeit einer Zeitzone.', parameters: { type: 'object', properties: { zone: { type: 'string', description: 'IANA-Zeitzone' } }, required: ['zone'] } }], maxTokens: 120, temperature: 0, signal: options.signal });
        const callMade = r.toolCalls.find((item) => item.name === 'get_time');
        if (!callMade) return `Kein Werkzeugaufruf (Antwort: „${r.text.slice(0, 60)}“).`;
        return String(callMade.arguments.zone ?? '').toUpperCase().includes('UTC') ? null : 'Werkzeug aufgerufen, aber Argument fehlt.';
      });
    }
    if (which.includes('json')) {
      await timed('json', async () => { const r = await call(endpoint, { model: model.modelId, messages: [{ role: 'user', content: 'Gib ausschließlich dieses JSON zurück, ohne Text oder Codeblock: {"ok": true, "n": 3}' }], maxTokens: 40, temperature: 0, signal: options.signal }); const raw = r.text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''); try { const parsed = JSON.parse(raw); return parsed.ok === true && parsed.n === 3 ? null : 'JSON gültig, Inhalt falsch.'; } catch { return `Kein gültiges JSON: „${r.text.slice(0, 60)}“`; } });
    }
    if (which.includes('vision')) {
      await timed('vision', async () => { const r = await call(endpoint, { model: model.modelId, messages: [{ role: 'user', content: 'Welche Farbe hat dieses Bild? Antworte mit einem Wort.', images: [{ mime: 'image/png', base64: RED_PNG }] }], maxTokens: 20, temperature: 0, signal: options.signal }); return /rot|red/i.test(r.text) ? null : `Farbe nicht erkannt: „${r.text.slice(0, 40)}“`; });
    }
  } catch (error) {
    // Schlüssel/Kontingent/Modell fehlt: weitere Tests würden nur Kontingent kosten.
    const done = new Set(results.map((item) => item.id));
    for (const id of which) if (!done.has(id)) results.push({ id, ok: false, ms: null, message: 'Übersprungen – vorheriger Test zeigte ein Konto-/Limitproblem.', skipped: true });
    void error;
  }
  return results;
}

const TEST_CAP: Partial<Record<ModelTestId, ModelCapability>> = { streaming: 'streaming', tools: 'tools', json: 'json', vision: 'vision' };

/** Testergebnisse in Fähigkeiten übernehmen: bestanden → ja (getestet), nicht bestanden → nein (getestet). Übersprungene ändern nichts. */
export function applyTestResults(model: ModelRecord, results: TestResult[], where: 'browser' | 'runner', now = new Date().toISOString()): Pick<ModelRecord, 'capabilities' | 'capEvidence' | 'tests' | 'lastTest'> {
  const capabilities = new Set(model.capabilities);
  const capEvidence = { ...(model.capEvidence ?? {}) };
  const tests = { ...(model.tests ?? {}) };
  for (const result of results) {
    if (result.skipped) continue;
    tests[result.id] = { ok: result.ok, at: now, ms: result.ms, message: result.message, where };
    const cap = TEST_CAP[result.id];
    if (!cap) continue;
    capEvidence[cap] = { state: result.ok ? 'yes' : 'no', source: 'tested', at: now, note: result.ok ? undefined : result.message.slice(0, 160) };
    if (result.ok) capabilities.add(cap); else capabilities.delete(cap);
  }
  const text = results.find((item) => item.id === 'text');
  return { capabilities: [...capabilities], capEvidence, tests, lastTest: text ? { at: now, ok: text.ok, message: text.message, latencyMs: text.ms ?? undefined } : model.lastTest };
}

/** Fähigkeit gilt nur als vorhanden, wenn sie nicht durch einen Test widerlegt wurde. */
export function capabilityState(model: ModelRecord, cap: ModelCapability): { state: 'yes' | 'no' | 'unknown'; source: 'declared' | 'tested' | 'heuristic' | null } {
  const evidence = model.capEvidence?.[cap];
  if (evidence) return { state: evidence.state, source: evidence.source };
  return model.capabilities.includes(cap) ? { state: 'yes', source: 'declared' } : { state: 'unknown', source: null };
}
