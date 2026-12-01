import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../src/core/providers/chat';
import { ResourceBlockedError, type GuardDecision } from '../../src/core/resources/manager';
import { assessCompatibility, buildProfile, deriveRequirements } from '../../src/core/supervisor/compat';
import { buildHandoffPackage, renderHandoff, type HandoffInput } from '../../src/core/supervisor/handoff';
import { classifyFailure, decideSwitch, validateHandoffAck } from '../../src/core/supervisor/switch';
import type { ModelRecord, TaskNode } from '../../src/core/types';

const model = (id: string, extra: Partial<ModelRecord> = {}): ModelRecord => ({ id: `p::${id}`, providerId: 'p', modelId: id, label: id, source: 'manual', capabilities: ['chat', 'tools'], contextWindow: 64000, maxOutputTokens: null, license: null, sizeBytes: null, quantization: null, costClass: 'free', pricing: { inputPerMTok: null, outputPerMTok: null, source: null }, rateLimitTier: null, qualityTier: 3, speedTier: 3, runtimes: ['hosted'], status: { catalog: true, downloaded: 'not-required', registered: true, inferenceReady: null }, enabled: true, updatedAt: '', ...extra });
const okDecision = (ratio: number | null = 0.2): GuardDecision => ({ allowed: true, level: 'ok', code: 'ok', reasons: [], cost: { allowed: true, costClass: 'free', reason: '', requiresConfirmation: false } as never, snapshots: ratio == null ? [] : [{ ratio, quality: 'DIRECTLY_MEASURED', label: 'Anfragen / Tag', remaining: 40, limit: 50 } as never], resumeAt: null });
const req = (extra: Partial<Parameters<typeof deriveRequirements>[0]> = {}) => deriveRequirements({ modes: [], tools: ['write_file'], taskText: 'Erzeuge Dateien', historyTokens: 3000, handoffTokens: 1500, toolSchemaTokens: 2000, ...extra });

describe('Compatibility Engine', () => {
  it('bewertet nach Aufgabe: ohne Tool Calling, zu kleiner Kontext oder kostenpflichtig → nicht geeignet', () => {
    const requirements = req();
    expect(assessCompatibility(requirements, buildProfile(model('chat', { capabilities: ['chat'], qualityTier: 5 }), { decision: okDecision() }), null, { costAllowed: true }).rating).toBe('unsuitable');
    expect(assessCompatibility(requirements, buildProfile(model('tiny', { contextWindow: 4000 }), { decision: okDecision() }), null, { costAllowed: true }).rating).toBe('unsuitable');
    const paid = assessCompatibility(requirements, buildProfile(model('paid', { costClass: 'paid', qualityTier: 5 }), { decision: okDecision() }), null, { costAllowed: false, costReason: 'kostenpflichtig' });
    expect(paid.rating).toBe('unsuitable');
    expect(paid.blockers).toContain('kostenpflichtig');
  });
  it('vollständig / weitgehend / eingeschränkt – abhängig von Mindestniveau, Kontext und Vergleich zum bisherigen Modell', () => {
    const previous = buildProfile(model('big', { qualityTier: 5 }));
    const coding = req({ modes: ['coding'] });
    expect(assessCompatibility(req(), buildProfile(model('same', { qualityTier: 4 }), { decision: okDecision() }), buildProfile(model('prev', { qualityTier: 4 })), { costAllowed: true }).rating).toBe('full');
    const weaker = assessCompatibility(coding, buildProfile(model('mid', { qualityTier: 3 }), { decision: okDecision() }), previous, { costAllowed: true });
    expect(weaker.rating).toBe('mostly');
    expect(weaker.warnings.join(' ')).toMatch(/schwächer als big/);
    expect(assessCompatibility(coding, buildProfile(model('small', { qualityTier: 2 }), { decision: okDecision() }), previous, { costAllowed: true }).rating).toBe('limited');
    const compact = assessCompatibility(req({ historyTokens: 30000 }), buildProfile(model('ctx', { contextWindow: 16000 }), { decision: okDecision() }), null, { costAllowed: true });
    expect(compact.rating).toBe('mostly');
    expect(compact.needsCompaction).toBe(true);
  });
  it('kennzeichnet Datenqualität je Dimension (deklariert, gemessen, geschätzt, unbekannt)', () => {
    const profile = buildProfile(model('m', { lastTest: { at: '', ok: true, message: '', latencyMs: 800 } }), { usage: [{ requests: 20, failed: 2, rateLimited: 0 } as never], decision: okDecision(0.5) });
    expect(profile.dims.toolCalling.source).toBe('declared');
    expect(profile.dims.reliability).toMatchObject({ source: 'measured', value: 0.9 });
    expect(profile.dims.speed.source).toBe('measured');
    expect(profile.dims.coding.source).toBe('estimated');
    expect(profile.dims.freeQuota.value).toBe(0.5);
    expect(buildProfile(model('n')).dims.freeQuota.source).toBe('unknown');
  });
});

describe('Wechsel-Auslöser und Modi', () => {
  it('klassifiziert Fehler als Auslöser', () => {
    expect(classifyFailure(new ProviderError('429', 'rate-limit', 429, 30_000))?.trigger).toBe('rate-limit');
    expect(classifyFailure(new ProviderError('429', 'rate-limit', 429, 6 * 3600_000))?.trigger).toBe('daily-quota');
    expect(classifyFailure(new ProviderError('quota', 'quota', 403))?.trigger).toBe('daily-quota');
    expect(classifyFailure(new ProviderError('monthly quota exceeded', 'quota', 403))?.trigger).toBe('monthly-quota');
    expect(classifyFailure(new ProviderError('503', 'server', 503))?.trigger).toBe('provider-outage');
    expect(classifyFailure(new ProviderError('404', 'not-found', 404))?.trigger).toBe('unavailable');
    expect(classifyFailure(new ProviderError('maximum context length', 'bad-request', 400))?.trigger).toBe('context-window');
    // HTTP 400 ohne Kontextbezug: anderes Modell versuchen statt den Auftrag abzubrechen; Inhaltsfilter: kein Wechsel.
    expect(classifyFailure(new ProviderError('invalid json', 'bad-request', 400))?.trigger).toBe('model-error');
    expect(classifyFailure(new ProviderError('blocked by content policy', 'bad-request', 400))).toBeNull();
    const quota = new ResourceBlockedError({ allowed: false, level: 'blocked', code: 'quota', reasons: ['Anfragen / Tag erschöpft'], cost: {} as never, snapshots: [{ status: 'exhausted', period: 'rolling-24h' } as never], resumeAt: null });
    expect(classifyFailure(quota)?.trigger).toBe('daily-quota');
    expect(classifyFailure(new ResourceBlockedError({ ...quota.decision, code: 'protection' }))?.trigger).toBe('resource-budget');
    expect(classifyFailure(new Error('x'))).toBeNull();
  });
  it('auto wählt nur geeignete, ask fragt, lock pausiert; ungeeignete Wunschmodelle werden abgelehnt', () => {
    const requirements = req();
    const good = assessCompatibility(requirements, buildProfile(model('good'), { decision: okDecision() }), null, { costAllowed: true });
    const limited = assessCompatibility(req({ modes: ['architecture-review'] }), buildProfile(model('weak', { qualityTier: 2 }), { decision: okDecision() }), null, { costAllowed: true });
    const bad = assessCompatibility(requirements, buildProfile(model('bad', { capabilities: ['chat'] }), { decision: okDecision() }), null, { costAllowed: true });
    expect(decideSwitch({ mode: 'auto', lockedModel: null }, [bad, good], { trigger: 'rate-limit' })).toMatchObject({ action: 'switch', target: { modelKey: 'p::good' } });
    expect(decideSwitch({ mode: 'auto', lockedModel: null }, [limited, bad], { trigger: 'rate-limit' }).action).toBe('ask');
    expect(decideSwitch({ mode: 'auto', lockedModel: null }, [bad], { trigger: 'rate-limit' }).action).toBe('pause');
    const ask = decideSwitch({ mode: 'ask', lockedModel: null }, [good, bad], { trigger: 'rate-limit' });
    expect(ask.action).toBe('ask');
    expect(ask.ranked.map((item) => item.modelKey)).toEqual(['p::good']);
    expect(decideSwitch({ mode: 'lock', lockedModel: 'p::x' }, [good], { trigger: 'rate-limit' }).action).toBe('pause');
    expect(decideSwitch({ mode: 'auto', lockedModel: null }, [good, bad], { trigger: 'user-request', requestedTarget: 'p::bad' })).toMatchObject({ action: 'pause' });
    expect(decideSwitch({ mode: 'lock', lockedModel: 'p::x' }, [good], { trigger: 'user-request', requestedTarget: 'p::good' }).action).toBe('switch');
  });
});

const task = (id: string, title: string, status: TaskNode['status'], extra: Partial<TaskNode> = {}): TaskNode => ({ id, runId: 'r', parentId: 'root', order: 0, title, description: '', priority: 3, dependsOn: [], status, requiredTools: [], requiredCapabilities: [], inputs: {}, validation: [`${title} geprüft`], agentId: null, tools: [], result: status === 'completed' ? `${title} fertig` : null, error: null, log: [], startedAt: null, endedAt: status === 'completed' ? '2026-12-01T00:00:00Z' : null, createdAt: '', updatedAt: '', ...extra });
const input = (extra: Partial<HandoffInput> = {}): HandoffInput => ({
  runId: 'r', seq: 1, agent: { id: 'main', role: 'main', name: 'Hauptagent' }, trigger: 'rate-limit', reason: '429', checkpointSeq: 3,
  project: { name: 'P', description: null, instructions: null, repo: 'o/r', workBranch: 'agentix/x' }, request: { title: 'Webseite bauen', prompt: 'Baue eine Webseite mit Kontaktformular', modes: [], agentInstructions: null },
  tasks: [task('root', 'Root', 'running', { parentId: null }), task('task_a', 'Layout', 'completed'), task('task_b', 'Formular', 'ready', { dependsOn: ['task_a'] }), task('task_c', 'Tests', 'pending', { dependsOn: ['task_b'] })],
  rootTaskId: 'root', currentTaskId: null, notes: ['Entscheidung: Vite statt Webpack'], documentation: [{ path: 'README.md', text: 'Readme '.repeat(2000) }, { path: 'docs/api.md', text: 'API '.repeat(3000) }],
  checkpointFiles: [{ path: 'index.html', sha256: 'a'.repeat(64), bytes: 10 }], git: { branch: 'agentix/x', baseCommit: 'b'.repeat(40), headCommit: 'c'.repeat(40), pushed: true, diffStat: ' index.html | 10 +', recentCommits: [{ sha: 'c'.repeat(40), subject: 'Layout' }] },
  events: [{ at: '2026-12-01T00:00:00Z', kind: 'tool', tool: 'write_file', title: 'Datei schreiben: index.html', status: 'ok' }], recentToolResults: [{ tool: 'write_file', content: 'Geschrieben' }],
  tools: ['read_file', 'write_file'], approvalRequired: ['delete_file'], pushEnabled: true, autonomous: false, unconfirmedExternalActions: ['github_create_pr (abc)'],
  previousModel: 'A', previousModelStatus: 'Rate Limit', plannedStopAt: null, resourceNotes: [], recoveryNotes: [], ...extra,
});

describe('Handoff Package', () => {
  it('enthält alle 18 Bestandteile und den nächsten konkreten Schritt', () => {
    const pkg = buildHandoffPackage(input());
    expect(pkg.format).toBe('agentix.handoff/v1');
    expect(pkg.completedTasks.map((item) => item.id)).toEqual(['task_a']);
    expect(pkg.openTasks.map((item) => item.id)).toEqual(['task_b', 'task_c']);
    expect(pkg.nextStep.taskId).toBe('task_b');
    expect(pkg.decisions).toEqual(['Entscheidung: Vite statt Webpack']);
    expect(pkg.openProblems.join(' ')).toMatch(/github_create_pr/);
    expect(pkg.validationCriteria[0]).toBe('Formular geprüft');
    for (const key of ['project', 'request', 'progress', 'completedTasks', 'openTasks', 'decisions', 'architecture', 'documentation', 'changedFiles', 'git', 'toolHistory', 'toolResults', 'errors', 'openProblems', 'permissions', 'resources', 'nextStep', 'validationCriteria']) expect(pkg).toHaveProperty(key);
  });
  it('passt sich kleinen Kontextfenstern an, ohne Pflichtabschnitte zu verlieren', () => {
    const pkg = buildHandoffPackage(input());
    const full = renderHandoff(pkg, 100_000);
    expect(full.omitted).toEqual([]);
    const small = renderHandoff(pkg, 1200);
    expect(small.text.length / 3.5).toBeLessThanOrEqual(1200 * 1.05);
    expect([...small.omitted, ...small.compacted]).toContain('documentation');
    expect(small.text).toMatch(/gekürzt/);
    expect(small.text).toContain('[task_b]');
    expect(small.text).toContain('Erledigte Aufgaben:');
    expect(small.text).toContain('Baue eine Webseite');
  });
  it('prüft die Bestätigung des neuen Modells gegen den tatsächlichen Zustand', () => {
    const pkg = buildHandoffPackage(input());
    const facts = { availableTools: ['read_file', 'write_file'], filesAvailable: { ok: true, missing: [] } };
    const good = validateHandoffAck(pkg, { projectGoal: 'Eine Webseite mit Kontaktformular bauen', completedTaskIds: ['task_a'], openTaskIds: ['task_b', 'task_c'], documentsReviewed: ['README.md'], requiredTools: ['write_file'], nextTaskId: 'task_b', nextAction: 'Formular umsetzen' }, facts);
    expect(good.passed).toBe(true);
    const wrong = validateHandoffAck(pkg, { projectGoal: 'Irgendwas anderes machen', completedTaskIds: ['task_a', 'task_b'], openTaskIds: ['task_c'], documentsReviewed: ['SECRET.md'], requiredTools: ['delete_everything'], nextTaskId: 'task_a', nextAction: 'x' }, facts);
    expect(wrong.passed).toBe(false);
    expect(wrong.checks.filter((check) => !check.ok).map((check) => check.item)).toEqual(['goal', 'tasks', 'open-tasks', 'documentation', 'tools', 'next-step']);
    const unsure = validateHandoffAck(pkg, { projectGoal: 'Eine Webseite mit Kontaktformular bauen', completedTaskIds: ['task_a'], openTaskIds: ['task_b', 'task_c'], documentsReviewed: ['README.md'], nextTaskId: 'task_b', nextAction: 'Formular umsetzen', uncertain: true }, facts);
    expect(unsure.uncertain).toBe(true);
  });
});
