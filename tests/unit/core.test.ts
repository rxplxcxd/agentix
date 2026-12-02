import { describe, expect, it } from 'vitest';
import { evaluateCost, fallbackAllowed } from '../../src/core/costPolicy';
import { combineModes, checkModeSupport } from '../../src/core/modes';
import { parseRateLimitHeaders, parseResetValue, ProviderError, type ChatResponse } from '../../src/core/providers/chat';
import { modelCostClass, validateCustomBaseUrl } from '../../src/core/providers/registry';
import { forecastFromSamples, combineRuntime } from '../../src/core/resources/forecast';
import { MemoryLedger, ResourceBlockedError, ResourceManager } from '../../src/core/resources/manager';
import { workerSnapshots } from '../../src/core/resources/worker';
import { routeModel } from '../../src/core/router';
import { buildTree, canTransition, progressOf, readyTasks } from '../../src/core/tasks';
import { groupEvents, summarize, fileActivity } from '../../src/core/events';
import { DEFAULT_COST_POLICY, DEFAULT_RESOURCE_PROTECTION, type AgentEvent, type ModelRecord, type ProviderConfig, type TaskNode, type WorkerRecord } from '../../src/core/types';
import { canonicalJson, nextMidnight, sha256Hex } from '../../src/core/util';

const now = '2026-11-30T12:00:00.000Z';
const provider = (templateId: string, extra: Partial<ProviderConfig> = {}): ProviderConfig => ({ id: templateId, templateId, label: templateId, baseUrl: '', enabled: true, freeConfirmed: false, secretName: null, hasBrowserSecret: false, createdAt: now, updatedAt: now, ...extra });
const model = (providerId: string, modelId: string, extra: Partial<ModelRecord> = {}): ModelRecord => ({
  id: `${providerId}::${modelId}`, providerId, modelId, label: modelId, source: 'manual', capabilities: ['chat', 'tools'], contextWindow: 128000, maxOutputTokens: null, license: null, sizeBytes: null, quantization: null,
  costClass: modelCostClass(providerId, modelId), pricing: { inputPerMTok: null, outputPerMTok: null, source: null }, rateLimitTier: null, qualityTier: 3, speedTier: 3, runtimes: ['hosted'],
  status: { catalog: true, downloaded: 'not-required', registered: true, inferenceReady: null }, enabled: true, updatedAt: now, ...extra,
});
const okResponse = (): ChatResponse => ({ text: 'ok', toolCalls: [], usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0, reasoningTokens: 0, reported: true }, finishReason: 'stop', rateLimit: null, latencyMs: 5 });

describe('Kostenpolitik (ZERO_COST / FREE_ONLY)', () => {
  it('blockiert kostenpflichtige Provider immer', () => {
    const decision = evaluateCost(DEFAULT_COST_POLICY, provider('openai', { freeConfirmed: true }), 'gpt-5');
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('paid-blocked');
  });
  it('erlaubt OpenRouter nur mit :free-Modellen', () => {
    expect(evaluateCost(DEFAULT_COST_POLICY, provider('openrouter'), 'meta-llama/llama-3.3-70b-instruct:free').allowed).toBe(true);
    expect(evaluateCost(DEFAULT_COST_POLICY, provider('openrouter'), 'openrouter/free').allowed).toBe(true);
    expect(evaluateCost(DEFAULT_COST_POLICY, provider('openrouter'), 'anthropic/claude-sonnet').allowed).toBe(false);
  });
  it('verlangt für Free-Tiers die Bestätigung „keine Zahlungsmethode“', () => {
    expect(evaluateCost(DEFAULT_COST_POLICY, provider('gemini'), 'gemini-2.5-flash').code).toBe('confirmation-missing');
    expect(evaluateCost(DEFAULT_COST_POLICY, provider('gemini', { freeConfirmed: true }), 'gemini-2.5-flash').allowed).toBe(true);
  });
  it('blockiert unbekannte Kosten und erlaubt lokale Laufzeiten', () => {
    expect(evaluateCost(DEFAULT_COST_POLICY, provider('custom_x'), 'foo').code).toBe('unknown-cost');
    expect(evaluateCost(DEFAULT_COST_POLICY, provider('ollama-runner'), 'qwen3:4b').allowed).toBe(true);
  });
  it('lässt nie einen kostenpflichtigen automatischen Ersatz zu', () => {
    const paidPolicy = { zeroCostMode: false, policy: 'ALLOW_PAID' as const, paidServicesAllowed: true, automaticPaidFallback: false, budgetEur: 5, spentEur: 0 };
    const decision = evaluateCost(paidPolicy, provider('openai'), 'gpt-5');
    expect(decision.allowed).toBe(true);
    expect(fallbackAllowed(paidPolicy, decision)).toBe(false);
  });
  it('validiert eigene Endpunkte gegen private Ziele', () => {
    expect(() => validateCustomBaseUrl('http://example.com')).toThrow();
    expect(() => validateCustomBaseUrl('https://127.0.0.1/v1')).toThrow();
    expect(() => validateCustomBaseUrl('https://x.local/v1')).toThrow();
    expect(validateCustomBaseUrl('https://api.example.com/v1/')).toBe('https://api.example.com/v1');
  });
});

describe('Rate-Limit-Header', () => {
  it('parst Dauer- und Epoch-Formate', () => {
    const base = Date.parse(now);
    expect(parseResetValue('1m30s', base)).toBe('2026-11-30T12:01:30.000Z');
    expect(parseResetValue('2m59.56s', base)).toBe(new Date(base + 179_560).toISOString());
    expect(parseResetValue('450ms', base)).toBe(new Date(base + 450).toISOString());
    expect(parseResetValue(String(base + 5000), base)).toBe(new Date(base + 5000).toISOString());
  });
  it('liest OpenAI-/Groq-Header als Live-Werte', () => {
    const headers = new Headers({ 'x-ratelimit-limit-requests': '1000', 'x-ratelimit-remaining-requests': '998', 'x-ratelimit-reset-requests': '2m59.56s', 'x-ratelimit-limit-tokens': '8000', 'x-ratelimit-remaining-tokens': '7500', 'x-ratelimit-reset-tokens': '7.5s' });
    const snapshot = parseRateLimitHeaders(headers, Date.parse(now))!;
    expect(snapshot.limitRequests).toBe(1000);
    expect(snapshot.remainingRequests).toBe(998);
    expect(snapshot.window).toBe('minute');
    expect(parseRateLimitHeaders(new Headers({}))).toBeNull();
  });
});

function manager(opts: { providers?: ProviderConfig[]; models?: ModelRecord[]; clock?: { t: number } } = {}) {
  const clock = opts.clock ?? { t: Date.parse(now) };
  const providers = opts.providers ?? [provider('openrouter')];
  const models = opts.models ?? [model('openrouter', 'meta-llama/llama-3.3-70b-instruct:free')];
  const ledger = new MemoryLedger();
  const events: string[] = [];
  const rm = new ResourceManager({
    ledger, getPolicy: () => DEFAULT_COST_POLICY, getProtection: () => DEFAULT_RESOURCE_PROTECTION,
    getProvider: (id) => providers.find((item) => item.id === id) ?? null,
    getModel: (providerId, modelId) => models.find((item) => item.providerId === providerId && item.modelId === modelId) ?? null,
    now: () => clock.t, onEvent: (event) => events.push(`${event.level}:${event.message}`), cacheTtlMs: 0,
  });
  return { rm, ledger, clock, events };
}

describe('Resource Manager', () => {
  it('blockiert kostenpflichtige Aufrufe vor dem Provider', async () => {
    const { rm } = manager({ providers: [provider('openai')], models: [model('openai', 'gpt-5')] });
    let called = false;
    await expect(rm.guard({ providerId: 'openai', model: 'gpt-5', estimate: { inputTokens: 10, outputTokens: 10 }, purpose: 'chat', holder: 't' }, async () => { called = true; return okResponse(); })).rejects.toBeInstanceOf(ResourceBlockedError);
    expect(called).toBe(false);
  });

  it('verbucht Verbrauch und wendet Schwellen 80/90/95/98 % auf dokumentierte Tageslimits an', async () => {
    const { rm, clock, events } = manager();
    const request = { providerId: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free', estimate: { inputTokens: 100, outputTokens: 50 }, purpose: 'agent-step' as const, holder: 'a1' };
    // OpenRouter :free: 50 Anfragen/Tag, 20/Minute (dokumentiert). Uhr vorstellen, damit nur das Tageslimit greift.
    for (let index = 0; index < 40; index += 1) { await rm.guard(request, async () => okResponse()); clock.t += 61_000; }
    let snapshot = (await rm.snapshots('openrouter', 'meta-llama/llama-3.3-70b-instruct:free')).find((item) => item.label === 'Anfragen / Tag')!;
    expect(snapshot.used).toBe(40);
    expect(snapshot.limit).toBe(50);
    expect(snapshot.quality).toBe('LOCALLY_ESTIMATED');
    expect(snapshot.status).toBe('warn');
    expect(events.some((event) => event.startsWith('warn:'))).toBe(true);
    for (let index = 0; index < 7; index += 1) { await rm.guard(request, async () => okResponse()); clock.t += 61_000; }
    // 47 + 1 geplant = 96 % → neue Aufgaben blockiert, laufende dürfen weiter
    await expect(rm.check({ ...request, purpose: 'new-task' })).resolves.toMatchObject({ allowed: false, code: 'protection' });
    await expect(rm.check(request)).resolves.toMatchObject({ allowed: true, level: 'critical' });
    await rm.guard(request, async () => okResponse()); clock.t += 61_000;
    // 48 + 1 = 98 % → auch aktive Schritte pausieren, Checkpoint-Aufrufe bleiben erlaubt
    await expect(rm.check(request)).resolves.toMatchObject({ allowed: false, code: 'protection' });
    await expect(rm.check({ ...request, purpose: 'checkpoint' })).resolves.toMatchObject({ allowed: true });
    snapshot = (await rm.snapshots('openrouter', 'meta-llama/llama-3.3-70b-instruct:free')).find((item) => item.label === 'Anfragen / Tag')!;
    expect(snapshot.remaining).toBe(2);
  });

  it('sperrt ein Modell nach HTTP 429 bis zum gemeldeten Reset', async () => {
    const { rm, clock } = manager();
    const request = { providerId: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free', estimate: { inputTokens: 100, outputTokens: 50 }, purpose: 'agent-step' as const, holder: 'a1' };
    await expect(rm.guard(request, async () => { throw new ProviderError('HTTP 429', 'rate-limit', 429, 120_000); })).rejects.toBeInstanceOf(ProviderError);
    const decision = await rm.check(request);
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('rate-limit');
    expect(Date.parse(decision.resumeAt!)).toBe(clock.t + 120_000);
    clock.t += 121_000;
    expect((await rm.check(request)).allowed).toBe(true);
  });

  it('blockiert eingestellte Dienste (GitHub Models, eingestellt am 30.07.2026)', async () => {
    const { rm } = manager({ providers: [provider('github-models', { freeConfirmed: true })], models: [model('github-models', 'openai/gpt-4.1-mini')] });
    const decision = await rm.check({ providerId: 'github-models', model: 'openai/gpt-4.1-mini', estimate: { inputTokens: 10, outputTokens: 10 }, purpose: 'agent-step', holder: 'x' });
    expect(decision).toMatchObject({ allowed: false, code: 'cost' });
    expect(decision.reasons[0]).toContain('eingestellt');
  });

  it('zeigt UNKNOWN, wenn der Anbieter kein Limit dokumentiert', async () => {
    const { rm } = manager({ providers: [provider('gemini', { freeConfirmed: true })], models: [model('gemini', 'gemini-2.5-flash')] });
    const snapshot = (await rm.snapshots('gemini', 'gemini-2.5-flash'))[0];
    expect(snapshot.limit).toBeNull();
    expect(snapshot.remaining).toBeNull();
    expect(snapshot.quality).toBe('UNKNOWN');
  });

  it('bevorzugt Live-Header (PROVIDER_CONFIRMED) gegenüber Dokumentation', async () => {
    const { rm, clock } = manager({ providers: [provider('groq', { freeConfirmed: true })], models: [model('groq', 'openai/gpt-oss-120b')] });
    const headers = new Headers({ 'x-ratelimit-limit-requests': '1000', 'x-ratelimit-remaining-requests': '10', 'x-ratelimit-reset-requests': '5h' });
    const live = parseRateLimitHeaders(headers, clock.t);
    await rm.guard({ providerId: 'groq', model: 'openai/gpt-oss-120b', estimate: { inputTokens: 1, outputTokens: 1 }, purpose: 'chat', holder: 'x' }, async () => ({ ...okResponse(), rateLimit: live }));
    const snapshot = (await rm.snapshots('groq', 'openai/gpt-oss-120b')).find((item) => item.label === 'Anfragen / Tag')!;
    expect(snapshot.quality).toBe('PROVIDER_CONFIRMED');
    expect(snapshot.remaining).toBe(10);
    expect(snapshot.status).toBe('blocked');
  });

  it('zählt laufende Reservierungen paralleler Agenten', async () => {
    const { rm } = manager();
    let release!: () => void;
    const pending = rm.guard({ providerId: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free', estimate: { inputTokens: 1, outputTokens: 1 }, purpose: 'agent-step', holder: 'agent-2' }, () => new Promise<ChatResponse>((resolve) => { release = () => resolve(okResponse()); }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(rm.reserved('openrouter', 'meta-llama/llama-3.3-70b-instruct:free')).toBe(1);
    release(); await pending;
    expect(rm.reserved('openrouter', 'meta-llama/llama-3.3-70b-instruct:free')).toBe(0);
  });
});

describe('Prognose', () => {
  it('liefert UNKNOWN bei zu wenigen Daten und einen Bereich bei ausreichenden Daten', () => {
    const t = Date.parse(now);
    expect(forecastFromSamples([{ at: t - 1000, amount: 1 }], 100, t).quality).toBe('UNKNOWN');
    const samples = Array.from({ length: 30 }, (_, index) => ({ at: t - index * 120_000, amount: 1 }));
    const forecast = forecastFromSamples(samples, 60, t);
    expect(forecast.quality).toBe('LOCALLY_ESTIMATED');
    expect(forecast.timeToLimitMs!.low).toBeLessThanOrEqual(forecast.timeToLimitMs!.high);
    // ~30/h → 60 Einheiten reichen grob zwei Stunden
    expect(forecast.timeToLimitMs!.low).toBeLessThan(3 * 3_600_000);
    expect(forecast.timeToLimitMs!.high).toBeGreaterThan(1 * 3_600_000);
    expect(forecastFromSamples(samples, null, t).quality).toBe('UNKNOWN');
    expect(combineRuntime([null, { low: 5, high: 10 }, { low: 3, high: 20 }])).toEqual({ low: 3, high: 10 });
  });
});

describe('Worker-Ressourcen', () => {
  it('berechnet die verbleibende Sitzungszeit aus dokumentierter Grenze und gemessener Laufzeit', () => {
    const t = Date.parse(now);
    const worker: WorkerRecord = { id: 'w1', kind: 'github-actions', label: 'gh', runId: 'r', status: 'online', startedAt: new Date(t - 3_600_000).toISOString(), heartbeatAt: new Date(t - 10_000).toISOString(), endedAt: null, session: { maxMs: 6 * 3_600_000, source: 'documentation', plannedStopAt: new Date(t - 3_600_000 + 5.5 * 3_600_000).toISOString() }, metrics: { cpuCount: 4, loadAvg1: 2, memTotal: 16e9, memFree: 8e9, diskTotal: 100e9, diskFree: 20e9, gpu: null, netRxBytes: null, netTxBytes: null, measuredAt: new Date(t - 10_000).toISOString() }, links: { runUrl: null }, activeTasks: 1 };
    const snapshots = workerSnapshots(worker, t, DEFAULT_RESOURCE_PROTECTION.thresholds);
    const session = snapshots.find((item) => item.type === 'worker-session')!;
    expect(session.remaining).toBe(4.5 * 3_600_000);
    expect(snapshots.find((item) => item.type === 'gpu')!.quality).toBe('UNKNOWN');
    expect(snapshots.find((item) => item.type === 'disk')!.status).toBe('warn');
  });
});

describe('Model Router', () => {
  it('wählt nur kostenlose, erreichbare Modelle mit Tool Calling', async () => {
    const providers = [provider('github-models', { freeConfirmed: true, secretName: 'GITHUB_TOKEN' }), provider('openai', { secretName: 'OPENAI_API_KEY' }), provider('openrouter', { secretName: 'OPENROUTER_API_KEY' })];
    const models = [
      model('openai', 'gpt-5', { qualityTier: 5 }),
      model('openrouter', 'x/y:free', { capabilities: ['chat'], qualityTier: 5 }),
      model('github-models', 'openai/gpt-4.1', { qualityTier: 5 }),
      model('openrouter', 'z/coder:free', { qualityTier: 4 }),
    ];
    const result = await routeModel(models, providers, DEFAULT_COST_POLICY, null, { required: ['tools'], preferQuality: true, environment: 'runner' });
    expect(result.chosen?.modelId).toBe('z/coder:free');
    expect(result.candidates.find((candidate) => candidate.model.modelId === 'openai/gpt-4.1')!.rejected).toMatch(/eingestellt/);
    expect(result.candidates.find((candidate) => candidate.model.modelId === 'gpt-5')!.rejected).toMatch(/kostenpflichtig/);
    expect(result.candidates.find((candidate) => candidate.model.modelId === 'x/y:free')!.rejected).toMatch(/Fähigkeiten/);
  });
  it('erreicht Browser-Provider nur mit Schlüssel im Tresor', async () => {
    const providers = [provider('openrouter')];
    const models = [model('openrouter', 'a:free')];
    const result = await routeModel(models, providers, DEFAULT_COST_POLICY, null, { required: [], preferQuality: false, environment: 'browser' });
    expect(result.chosen).toBeNull();
  });
});

const task = (id: string, extra: Partial<TaskNode> = {}): TaskNode => ({ id, runId: 'r', parentId: null, order: 0, title: id, description: '', priority: 3, dependsOn: [], status: 'pending', requiredTools: [], requiredCapabilities: [], inputs: {}, validation: [], agentId: null, tools: [], result: null, error: null, log: [], startedAt: null, endedAt: null, createdAt: now, updatedAt: now, ...extra });

describe('Task-Engine', () => {
  it('berücksichtigt Abhängigkeiten und Prioritäten', () => {
    const tasks = [task('a', { priority: 2 }), task('b', { dependsOn: ['a'], priority: 1 }), task('c', { priority: 1 })];
    expect(readyTasks(tasks).map((item) => item.id)).toEqual(['c', 'a']);
    tasks[0].status = 'completed';
    expect(readyTasks(tasks).map((item) => item.id)).toEqual(['b', 'c']);
  });
  it('berechnet Fortschritt nur aus echten Blattstatus', () => {
    const tasks = [task('root'), task('a', { parentId: 'root', status: 'completed' }), task('b', { parentId: 'root', status: 'running' }), task('c', { parentId: 'root', status: 'cancelled' })];
    expect(progressOf(tasks)).toMatchObject({ done: 1, total: 2, ratio: 0.5, running: 1 });
    expect(progressOf([]).ratio).toBeNull();
    expect(buildTree(tasks)[0].children).toHaveLength(3);
  });
  it('verbietet ungültige Statuswechsel', () => {
    expect(canTransition('completed', 'running')).toBe(false);
    expect(canTransition('paused', 'ready')).toBe(true);
  });
});

const ev = (seq: number, extra: Partial<AgentEvent>): AgentEvent => ({ id: `e${seq}`, seq, runId: 'r', at: new Date(Date.parse(now) + seq * 1000).toISOString(), agentId: 'main', taskId: null, kind: 'tool', tool: null, status: 'ok', title: '', detail: null, durationMs: 10, callId: null, file: null, data: null, ...extra });

describe('Aktivitätsgruppen', () => {
  it('bündelt echte Tool-/Dateiereignisse und fasst sie zusammen', () => {
    const events = [
      ev(1, { kind: 'status', title: 'Ich analysiere gerade die Projektstruktur.' }),
      ev(2, { kind: 'file', tool: 'read_file', file: { op: 'read', path: 'a.ts' } }),
      ev(3, { kind: 'file', tool: 'read_file', file: { op: 'read', path: 'b.ts' } }),
      ev(4, { kind: 'tool', tool: 'run_command', callId: 'c1', status: 'started' }),
      ev(5, { kind: 'tool', tool: 'run_command', callId: 'c1', status: 'ok' }),
      ev(6, { kind: 'file', tool: 'edit_file', file: { op: 'modify', path: 'a.ts', diff: '-a\n+b' } }),
      ev(7, { kind: 'checkpoint', title: 'Checkpoint 1 gespeichert' }),
    ];
    const groups = groupEvents(events);
    expect(groups.map((group) => group.kind)).toEqual(['single', 'group', 'single']);
    expect(groups[1].events).toHaveLength(4); // started-Ereignis durch Abschluss ersetzt
    expect(groups[1].summary).toBe('2 Dateien gelesen, 1 Datei geändert, 1 Befehl ausgeführt');
    expect(summarize([])).toBe('0 Aktionen');
    expect(fileActivity(events).find((entry) => entry.path === 'a.ts')!.ops).toEqual(['read', 'modify']);
  });
});

describe('Modi', () => {
  it('verändern die Arbeitsweise tatsächlich und melden fehlende Fähigkeiten', () => {
    const effects = combineModes(['think-harder', 'deep-research']);
    expect(effects.reasoningEffort).toBe('high');
    expect(effects.requireSources).toBe(true);
    expect(effects.requiredTools).toContain('web_search');
    expect(effects.extraValidationPasses).toBe(1);
    const issues = checkModeSupport(['coding'], { capabilities: ['chat'], label: 'Mini', contextWindow: 4000 }, ['read_file'], { reasoningSupported: false });
    expect(issues.some((issue) => issue.severity === 'blocking' && issue.message.includes('Tool Calling'))).toBe(true);
  });
});

describe('Hilfsfunktionen', () => {
  it('berechnet Mitternacht in Pacific Time korrekt', () => {
    expect(nextMidnight(new Date('2026-11-30T12:00:00Z'), 'America/Los_Angeles').toISOString()).toBe('2026-12-01T08:00:00.000Z');
    expect(nextMidnight(new Date('2026-07-01T12:00:00Z'), 'America/Los_Angeles').toISOString()).toBe('2026-07-02T07:00:00.000Z');
  });
  it('erzeugt stabile kanonische Prüfsummen', async () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
