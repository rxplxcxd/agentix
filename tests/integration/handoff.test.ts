/**
 * Abnahmetests des Master Supervisors (Intelligent Model Handoff) – jeweils mit echtem Runner-Prozess,
 * echtem Dateispeicher, echten Werkzeugen (Dateien, Git) und deterministischen Test-Doppelgängern als Modelle.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentInstance, Run } from '../../src/core/types';
import { allEvents, buildRunner, makeEnv, RUNNER, runRunner, seed, testModel } from '../helpers/harness';
import { planScript, startScriptedModel, toolResults, type ScriptedCall } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });

const PLAN: Array<{ title: string; work: ScriptedCall }> = [
  { title: 'Datei A', work: { name: 'write_file', args: { path: 'out/a.txt', content: 'A\n' } } },
  { title: 'Datei B', work: { name: 'write_file', args: { path: 'out/b.txt', content: 'B\n' } } },
  { title: 'Datei C', work: { name: 'write_file', args: { path: 'out/c.txt', content: 'C\n' } } },
];

function gitInit(cwd: string) {
  const run = (...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  run('init', '-q', '-b', 'main'); run('add', '.'); run('commit', '-q', '-m', 'init');
}

async function project(name: string) {
  const env = await makeEnv(name); cleanups.push(env.cleanup);
  await fs.writeFile(path.join(env.workspace, 'README.md'), '# Projekt Handoff\n\nDrei Dateien A, B und C erzeugen.\n');
  await fs.writeFile(path.join(env.workspace, 'ARCHITECTURE.md'), '# Architektur\n\nAusgaben liegen unter out/.\n');
  gitInit(env.workspace);
  return env;
}

const provider = (id: string, url: string, extra: Record<string, unknown> = {}) => ({ id, templateId: 'custom', label: id, baseUrl: url, freeConfirmed: true, secretName: `CUSTOM_${id.toUpperCase()}_API_KEY`, ...extra });
const keys = (...ids: string[]) => ({ AGENTIX_CONTROL_CHECK_MS: '200', ...Object.fromEntries(ids.map((id) => [`CUSTOM_${id.toUpperCase()}_API_KEY`, 'x'])) });
const records = async (env: { repo: import('../../runner/repo').Repo }, runId: string) => (await env.repo.handoffs(runId)).sort((a, b) => a.seq - b.seq);
const state = async (env: { repo: import('../../runner/repo').Repo }, runId: string) => (await env.repo.run(runId))!.data as Run;
const writes = (events: Awaited<ReturnType<typeof allEvents>>, file: string) => events.filter((event) => event.kind === 'file' && event.file?.path === file && ['create', 'modify'].includes(event.file.op)).length;

/** Fehler injizieren, sobald model-a eine Aufgabe abgeschlossen hat (mitten im Auftrag). */
const failAfterFirst = (status: number, retryAfterSec?: number) => ({ failWhen: ({ model, done }: { model: string; done: number }) => (model === 'model-a' && done >= 1 ? { httpStatus: status, retryAfterSec } : null) });

describe('Master Supervisor – Modellwechsel', () => {
  it('1+7: HTTP 429 mitten im Auftrag → Checkpoint, Übergabepaket, automatische Auswahl, Validierung, QA durch drittes Modell, keine Doppelarbeit', async () => {
    const env = await project('h429');
    const server = await startScriptedModel(planScript(PLAN, failAfterFirst(429, 3600)), { models: ['model-a', 'model-b', 'model-c', 'model-chat'] });
    const run = await seed(env.repo, {
      providers: [provider('p1', server.url)],
      models: [
        testModel('p1', 'model-a', { qualityTier: 5 }),
        testModel('p1', 'model-b', { qualityTier: 4 }),
        testModel('p1', 'model-c', { qualityTier: 2 }),
        testModel('p1', 'model-chat', { qualityTier: 5, capabilities: ['chat'] }),
      ],
      run: { title: 'Drei Dateien', prompt: 'Erzeuge out/a.txt, out/b.txt und out/c.txt.' },
    });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, ...keys('p1') });
    expect(result.code, result.output).toBe(0);
    const final = await state(env, run.id);
    expect(final.status).toBe('completed');
    const [handoff] = await records(env, run.id);
    expect(handoff.trigger).toBe('rate-limit');
    expect(handoff.fromModel).toBe('p1::model-a');
    expect(handoff.toModel).toBe('p1::model-b'); // bestes geeignetes Modell, nicht das stärkere ohne Tool Calling
    expect(handoff.status).toBe('completed');
    expect(handoff.validation?.passed).toBe(true);
    expect(handoff.checkpointSeq).toBeGreaterThan(0);
    expect(handoff.packageFormat).toBe('agentix.handoff/v1');
    expect(handoff.candidates.find((item) => item.modelKey === 'p1::model-chat')?.rating).toBe('unsuitable');
    const pkg = handoff.package as { completedTasks: unknown[]; openTasks: unknown[]; documentation: Array<{ path: string }>; git: { headCommit: string } | null; nextStep: { taskId: string } };
    expect(pkg.completedTasks).toHaveLength(1);
    expect(pkg.openTasks).toHaveLength(2);
    expect(pkg.documentation.map((doc) => doc.path)).toEqual(expect.arrayContaining(['README.md', 'ARCHITECTURE.md']));
    expect(pkg.git?.headCommit).toBeTruthy();
    // Das Ersatzmodell wurde nie mit dem Chat-Modell verwechselt und hat den Zustand bestätigt, bevor es schrieb
    expect(server.requests.some((request) => request.model === 'model-chat')).toBe(false);
    const bRequests = server.requests.filter((request) => request.model === 'model-b');
    expect(bRequests[0].tools).toContain('confirm_handoff');
    expect(bRequests[0].tools).not.toContain('write_file');
    // Keine doppelten Dateiänderungen
    const events = await allEvents(env.repo, run.id);
    expect(writes(events, 'out/a.txt')).toBe(1);
    expect(writes(events, 'out/b.txt')).toBe(1);
    expect(writes(events, 'out/c.txt')).toBe(1);
    expect(events.some((event) => event.kind === 'handoff' && /model-b ist mit den benötigten Werkzeugen kompatibel und übernimmt die Aufgabe/.test(event.title))).toBe(true);
    expect(events.some((event) => event.kind === 'handoff' && event.title.startsWith('Übergabe validiert'))).toBe(true);
    // Qualitätskontrolle durch unabhängiges Modell (model-c), genau einmal
    expect(events.filter((event) => event.kind === 'handoff' && event.title === 'Qualitätskontrolle nach Modellwechsel abgeschlossen')).toHaveLength(1);
    const agents = (await env.repo.agents(run.id)) as AgentInstance[];
    const qa = agents.find((agent) => agent.role === 'qa');
    expect(qa?.model).toBe('model-c');
    expect(final.supervisor?.pendingReview).toBeNull();
    expect(await fs.readFile(path.join(env.workspace, 'out/c.txt'), 'utf8')).toBe('C\n');
    await server.close();
  }, 90_000);

  it('2: Provider-Ausfall (HTTP 503) → Wechsel zu einem anderen Anbieter', async () => {
    const env = await project('h503');
    const down = await startScriptedModel(planScript(PLAN, failAfterFirst(503)), { models: ['model-a'] });
    const up = await startScriptedModel(planScript(PLAN), { models: ['model-b'] });
    const run = await seed(env.repo, { providers: [provider('pa', down.url), provider('pb', up.url)], models: [testModel('pa', 'model-a', { qualityTier: 4 }), testModel('pb', 'model-b', { qualityTier: 3 })], run: { title: 'Ausfall', prompt: 'Erzeuge drei Dateien.' } });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, ...keys('pa', 'pb') });
    expect(result.code, result.output).toBe(0);
    expect((await state(env, run.id)).status).toBe('completed');
    const [handoff] = await records(env, run.id);
    expect(handoff.trigger).toBe('provider-outage');
    expect(handoff.toModel).toBe('pb::model-b');
    expect(handoff.validation?.passed).toBe(true);
    await down.close(); await up.close();
  }, 90_000);

  it('3: ausgeschöpftes Tageskontingent (dokumentiertes Limit) → Wechsel vor dem nächsten Aufruf, ohne Anfrage an den erschöpften Anbieter', async () => {
    const env = await project('hquota');
    const limited = await startScriptedModel(planScript(PLAN), { models: ['z/coder:free'], rateHeaders: false });
    const other = await startScriptedModel(planScript(PLAN), { models: ['model-b'] });
    const run = await seed(env.repo, {
      providers: [{ id: 'openrouter', templateId: 'openrouter', label: 'OpenRouter', baseUrl: limited.url, freeConfirmed: true, secretName: 'OPENROUTER_API_KEY' }, provider('pb', other.url)],
      models: [testModel('openrouter', 'z/coder:free', { qualityTier: 4, costClass: 'free' }), testModel('pb', 'model-b', { qualityTier: 3 })],
      run: { title: 'Kontingent', prompt: 'Erzeuge drei Dateien.', preferredModel: 'openrouter::z/coder:free' },
    });
    // 47 von 50 Tagesanfragen sind laut Verbrauchsbuch verbraucht; Resource Protection ist ausgeschaltet, damit das harte Limit greift.
    const day = new Date().toISOString().slice(0, 10);
    if (new Date().getUTCHours() === 23 && new Date().getUTCMinutes() > 58) await new Promise((resolve) => setTimeout(resolve, 70_000));
    await env.repo.store.commit([
      { type: 'update', path: env.repo.path('settings', 'main'), data: { resourceProtection: { enabled: false, autoPause: false, blockPaidFallbacks: true, autoModelSwitch: true, checkpointBeforeEnd: true, thresholds: { warn: 0.8, critical: 0.9, blockNew: 0.95, pauseActive: 0.98 }, sessionSafetyMarginMin: 25 } } },
      { type: 'set', path: env.repo.path('usage', `${day}__openrouter__z_coder_free`), data: { id: `${day}__openrouter__z_coder_free`, day, providerId: 'openrouter', model: 'z/coder:free', requests: 47, failed: 0, rateLimited: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, hourly: { [String(new Date().getUTCHours()).padStart(2, '0')]: 47 }, lastAt: null, live: null, blockedUntil: null } },
    ]);
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, OPENROUTER_API_KEY: 'x', ...keys('pb') });
    expect(result.code, result.output).toBe(0);
    expect((await state(env, run.id)).status).toBe('completed');
    const [handoff] = await records(env, run.id);
    expect(handoff.trigger).toBe('daily-quota');
    expect(handoff.toModel).toBe('pb::model-b');
    expect(limited.requests.length).toBe(3); // genau bis zum Limit, keine Anfrage darüber hinaus
    await limited.close(); await other.close();
  }, 90_000);

  it('5+6: Übergabe an Modell mit kleinerem Kontextfenster (Paket verdichtet) – Modelle ohne Tool Calling sind nie Kandidaten', async () => {
    const env = await project('hctx');
    await fs.writeFile(path.join(env.workspace, 'README.md'), `# Projekt\n\n${'Lange Dokumentation. '.repeat(900)}`);
    await fs.mkdir(path.join(env.workspace, 'docs'));
    for (const name of ['guide', 'api', 'deploy', 'testing']) await fs.writeFile(path.join(env.workspace, 'docs', `${name}.md`), `# ${name}\n\n${`Abschnitt ${name}: Details und Beispiele. `.repeat(200)}`);
    execFileSync('git', ['add', '.'], { cwd: env.workspace });
    execFileSync('git', ['commit', '-qam', 'docs'], { cwd: env.workspace, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    const server = await startScriptedModel(planScript(PLAN, failAfterFirst(429, 600)), { models: ['model-a', 'model-small', 'model-notools'] });
    const run = await seed(env.repo, {
      providers: [provider('p1', server.url)],
      models: [testModel('p1', 'model-a', { qualityTier: 4, contextWindow: 128000 }), testModel('p1', 'model-small', { qualityTier: 3, contextWindow: 9000 }), testModel('p1', 'model-notools', { qualityTier: 5, contextWindow: 200000, capabilities: ['chat', 'json'] })],
      run: { title: 'Kleiner Kontext', prompt: 'Erzeuge drei Dateien.' },
    });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, ...keys('p1') });
    expect(result.code, result.output).toBe(0);
    expect((await state(env, run.id)).status).toBe('completed');
    const [handoff] = await records(env, run.id);
    expect(handoff.toModel).toBe('p1::model-small');
    expect(handoff.compat?.rating).toBe('mostly');
    expect(handoff.compat?.warnings.join(' ')).toMatch(/Kleineres Kontextfenster/);
    expect(handoff.recovery?.notes.join(' ')).toMatch(/verdichtet/);
    expect(handoff.candidates.find((item) => item.modelKey === 'p1::model-notools')?.blockers.join(' ')).toMatch(/Kein Tool Calling/);
    const first = server.requests.find((request) => request.model === 'model-small')!;
    expect(JSON.stringify(first.messages).length / 3.5).toBeLessThan(9000 * 0.82);
    expect(server.requests.some((request) => request.model === 'model-notools')).toBe(false);
    await server.close();
  }, 90_000);

  it('8: Ask Before Switching – Vorschläge speichern, kontrolliert warten, Auswahl des Nutzers übernehmen', async () => {
    const env = await project('hask');
    const server = await startScriptedModel(planScript(PLAN, failAfterFirst(429, 3600)), { models: ['model-a', 'model-b', 'model-c'] });
    const run = await seed(env.repo, {
      providers: [provider('p1', server.url)],
      models: [testModel('p1', 'model-a', { qualityTier: 4 }), testModel('p1', 'model-b', { qualityTier: 3 }), testModel('p1', 'model-c', { qualityTier: 2 })],
      run: { title: 'Nachfragen', prompt: 'Erzeuge drei Dateien.', modelPolicy: { mode: 'ask', lockedModel: null } },
    });
    const first = await runRunner(env, { AGENTIX_RUN_ID: run.id, AGENTIX_SWITCH_WAIT_MS: '1500', ...keys('p1') });
    expect(first.code, first.output).toBe(0);
    let current = await state(env, run.id);
    expect(current.status).toBe('waiting');
    expect(current.pendingModelSwitch?.proposals.map((item) => item.modelKey)).toEqual(['p1::model-b', 'p1::model-c']);
    expect(current.pendingModelSwitch?.trigger).toBe('rate-limit');
    expect(server.requests.some((request) => request.model !== 'model-a')).toBe(false); // ohne Zustimmung kein Wechsel
    // Nutzer wählt das schwächere Modell C
    await env.repo.updateRun(run.id, { 'control.modelSwitchChoice': { handoffSeq: current.pendingModelSwitch!.handoffSeq, modelKey: 'p1::model-c' }, status: 'ready' });
    const second = await runRunner(env, keys('p1'));
    expect(second.code, second.output).toBe(0);
    current = await state(env, run.id);
    expect(current.status).toBe('completed');
    expect(current.pendingModelSwitch).toBeNull();
    const [handoff] = await records(env, run.id);
    expect(handoff.toModel).toBe('p1::model-c');
    expect(handoff.status).toBe('completed');
    expect(handoff.validation?.passed).toBe(true);
    expect(server.requests.some((request) => request.model === 'model-b' && !request.messages.some((message) => String(message.content).includes('QA Agent')))).toBe(false);
    await server.close();
  }, 90_000);

  it('9+10: ungeeignetes und kostenpflichtiges Wunschmodell werden abgelehnt; ohne kostenloses Ersatzmodell wird gesichert pausiert', async () => {
    const env = await project('hcost');
    const free = await startScriptedModel(planScript(PLAN, { failWhen: ({ model, done }) => (model === 'model-a' && done >= 2 ? { httpStatus: 429, retryAfterSec: 1800 } : null) }), { delayMs: ({ model }) => (model === 'model-a' ? 250 : 0), models: ['model-a', 'model-chat'] });
    const paid = await startScriptedModel(planScript(PLAN), { models: ['gpt-5'] });
    const run = await seed(env.repo, {
      providers: [provider('p1', free.url), { id: 'openai', templateId: 'openai', label: 'OpenAI', baseUrl: paid.url, freeConfirmed: true, secretName: 'OPENAI_API_KEY' }],
      models: [testModel('p1', 'model-a', { qualityTier: 3 }), testModel('p1', 'model-chat', { qualityTier: 5, capabilities: ['chat'] }), testModel('openai', 'gpt-5', { qualityTier: 5, costClass: 'paid' })],
      run: { title: 'Kosten', prompt: 'Erzeuge drei Dateien.' },
    });
    const child = spawn(process.execPath, [RUNNER], { env: { PATH: process.env.PATH, HOME: process.env.HOME, AGENTIX_STORE: `file:${env.storeDir}`, AGENTIX_UID: 'u1', AGENTIX_WORKSPACE: env.workspace, AGENTIX_CACHE_DIR: path.join(env.tmp, 'cache'), AGENTIX_ALLOW_TEST_PROVIDER: '1', AGENTIX_WORKER_KIND: 'local', AGENTIX_EVENT_INTERVAL_MS: '200', AGENTIX_RUN_ID: run.id, OPENAI_API_KEY: 'sk-test', ...keys('p1') }, stdio: 'ignore' });
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
    // Während der Arbeit: Nutzer wünscht zuerst ein Modell ohne Tool Calling, danach ein kostenpflichtiges
    const until = async (predicate: () => Promise<boolean>) => { for (let i = 0; i < 200 && !(await predicate()); i += 1) await new Promise((resolve) => setTimeout(resolve, 100)); };
    await until(async () => (free.requests.length >= 2));
    await env.repo.updateRun(run.id, { 'control.modelSwitchRequest': { target: 'p1::model-chat', at: new Date().toISOString() } });
    await until(async () => (await records(env, run.id)).length >= 1);
    await env.repo.updateRun(run.id, { 'control.modelSwitchRequest': { target: 'openai::gpt-5', at: new Date(Date.now() + 1).toISOString() } });
    expect(await exited).toBe(0);
    const list = await records(env, run.id);
    const rejectedChat = list.find((item) => item.trigger === 'user-request' && item.compat?.modelKey === 'p1::model-chat');
    const rejectedPaid = list.find((item) => item.trigger === 'user-request' && item.compat?.modelKey === 'openai::gpt-5');
    expect(rejectedChat?.status).toBe('failed');
    expect(rejectedChat?.problems.join(' ')).toMatch(/nicht geeignet.*Tool Calling/);
    expect(rejectedPaid?.status).toBe('failed');
    expect(rejectedPaid?.compat?.blockers.join(' ')).toMatch(/kostenpflichtig|Zero-Cost/i);
    // Danach 429 auf model-a: einziges „Ersatzmodell“ ist kostenpflichtig → gesichert pausieren
    const final = await state(env, run.id);
    expect(final.status).toBe('waiting');
    expect(final.waitingReason).toMatch(/Kein geeignetes kostenloses Ersatzmodell/);
    expect(final.nextWakeAt).not.toBeNull();
    const paused = list.find((item) => item.trigger === 'rate-limit')!;
    expect(paused.status).toBe('paused');
    expect(paid.requests).toHaveLength(0);
    expect(free.requests.some((request) => request.model === 'model-chat')).toBe(false);
    await free.close(); await paid.close();
  }, 90_000);

  it('Manual Model Lock: festgelegtes Modell limitiert → kein Wechsel, Auftrag gesichert und pausiert', async () => {
    const env = await project('hlock');
    const server = await startScriptedModel(planScript(PLAN, failAfterFirst(429, 900)), { models: ['model-a', 'model-b'] });
    const run = await seed(env.repo, {
      providers: [provider('p1', server.url)], models: [testModel('p1', 'model-a', { qualityTier: 3 }), testModel('p1', 'model-b', { qualityTier: 5 })],
      run: { title: 'Lock', prompt: 'Erzeuge drei Dateien.', modelPolicy: { mode: 'lock', lockedModel: 'p1::model-a' } },
    });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, ...keys('p1') });
    expect(result.code, result.output).toBe(0);
    const final = await state(env, run.id);
    expect(final.status).toBe('waiting');
    expect(final.waitingReason).toMatch(/Manual Model Lock/);
    expect(final.nextWakeAt).not.toBeNull();
    expect(server.requests.some((request) => request.model === 'model-b')).toBe(false);
    expect((await env.repo.checkpoints(run.id)).length).toBeGreaterThan(0);
    await server.close();
  }, 60_000);
});

describe('Master Supervisor – Unterbrechungen', () => {
  it('11: Absturz während der Übergabe (Validierung läuft) → nächster Worker erkennt die unterbrochene Übergabe und schließt sie sauber ab', async () => {
    const env = await project('hcrash');
    const server = await startScriptedModel(planScript(PLAN, failAfterFirst(429, 3600)), { models: ['model-a', 'model-b'], delayMs: ({ tools }) => (tools.includes('confirm_handoff') ? 1500 : 0) });
    const run = await seed(env.repo, { providers: [provider('p1', server.url)], models: [testModel('p1', 'model-a', { qualityTier: 4 }), testModel('p1', 'model-b', { qualityTier: 3 })], run: { title: 'Crash', prompt: 'Erzeuge drei Dateien.' } });
    const child = spawn(process.execPath, [RUNNER], { env: { PATH: process.env.PATH, HOME: process.env.HOME, AGENTIX_STORE: `file:${env.storeDir}`, AGENTIX_UID: 'u1', AGENTIX_WORKSPACE: env.workspace, AGENTIX_CACHE_DIR: path.join(env.tmp, 'cache'), AGENTIX_ALLOW_TEST_PROVIDER: '1', AGENTIX_WORKER_KIND: 'local', AGENTIX_EVENT_INTERVAL_MS: '200', AGENTIX_LEASE_MS: '2000', AGENTIX_HEARTBEAT_MS: '700', AGENTIX_RUN_ID: run.id, ...keys('p1') }, stdio: 'ignore' });
    for (let i = 0; i < 300; i += 1) {
      const list = await records(env, run.id).catch(() => []);
      if (list[0]?.status === 'validating' && server.requests.some((request) => request.tools.includes('confirm_handoff'))) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    child.kill('SIGKILL');
    await new Promise((resolve) => child.on('exit', resolve));
    expect((await records(env, run.id))[0].status).toBe('validating');
    await new Promise((resolve) => setTimeout(resolve, 2200)); // Lease läuft ab
    const second = await runRunner(env, { AGENTIX_RUN_ID: run.id, ...keys('p1') });
    expect(second.code, second.output).toBe(0);
    expect((await state(env, run.id)).status).toBe('completed');
    const list = await records(env, run.id);
    expect(list[0].status).toBe('interrupted');
    expect(list[1].trigger).toBe('recovery');
    expect(list[1].status).toBe('completed');
    expect(list[1].validation?.passed).toBe(true);
    const events = await allEvents(env.repo, run.id);
    expect(events.some((event) => event.kind === 'handoff' && /Übergabe #1 wurde unterbrochen/.test(event.title))).toBe(true);
    expect(writes(events, 'out/a.txt')).toBe(1);
    await server.close();
  }, 90_000);

  it('4+12: Absturz des Supervisors nach erfolgter Übergabe → Zustand (Übergaben, offene QA, gesperrtes Modell) wird aus dem Speicher wiederhergestellt', async () => {
    const env = await project('hsup');
    const server = await startScriptedModel(planScript(PLAN, failAfterFirst(429, 3600)), { models: ['model-a', 'model-b'], delayMs: ({ model, tools }) => (model === 'model-b' && !tools.includes('confirm_handoff') ? 400 : 0) });
    const run = await seed(env.repo, { providers: [provider('p1', server.url)], models: [testModel('p1', 'model-a', { qualityTier: 4 }), testModel('p1', 'model-b', { qualityTier: 3 })], run: { title: 'Supervisor-Absturz', prompt: 'Erzeuge drei Dateien.' } });
    const child = spawn(process.execPath, [RUNNER], { env: { PATH: process.env.PATH, HOME: process.env.HOME, AGENTIX_STORE: `file:${env.storeDir}`, AGENTIX_UID: 'u1', AGENTIX_WORKSPACE: env.workspace, AGENTIX_CACHE_DIR: path.join(env.tmp, 'cache'), AGENTIX_ALLOW_TEST_PROVIDER: '1', AGENTIX_WORKER_KIND: 'local', AGENTIX_EVENT_INTERVAL_MS: '200', AGENTIX_LEASE_MS: '2000', AGENTIX_HEARTBEAT_MS: '700', AGENTIX_RUN_ID: run.id, ...keys('p1') }, stdio: 'ignore' });
    for (let i = 0; i < 300; i += 1) {
      const list = await records(env, run.id).catch(() => []);
      const tasks = await env.repo.tasks(run.id).catch(() => []);
      // Erst abbrechen, wenn auch das Schreib-Ereignis gespeichert ist (Ereignisse werden gebündelt alle 200 ms gesichert).
      if (list[0]?.status === 'completed' && tasks.some((task) => task.title === 'Datei B' && task.status === 'completed') && writes(await allEvents(env.repo, run.id).catch(() => []), 'out/b.txt') >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    child.kill('SIGKILL');
    await new Promise((resolve) => child.on('exit', resolve));
    const before = await state(env, run.id);
    expect(before.status).toBe('running');
    expect(before.supervisor?.handoffSeq).toBe(1);
    expect(before.supervisor?.pendingReview?.toModel).toBe('p1::model-b');
    await new Promise((resolve) => setTimeout(resolve, 2200));
    const aBefore = server.requests.filter((request) => request.model === 'model-a').length;
    const second = await runRunner(env, { AGENTIX_RUN_ID: run.id, ...keys('p1') });
    expect(second.code, second.output).toBe(0);
    const final = await state(env, run.id);
    expect(final.status).toBe('completed');
    expect(final.supervisor?.pendingReview).toBeNull();
    expect(final.supervisor?.reviews).toBe(1);
    // model-a blieb laut Verbrauchsbuch gesperrt (429 bis Reset) – kein erneuter Versuch
    expect(server.requests.filter((request) => request.model === 'model-a').length).toBe(aBefore);
    const events = await allEvents(env.repo, run.id);
    expect(events.filter((event) => event.kind === 'handoff' && event.title === 'Qualitätskontrolle nach Modellwechsel abgeschlossen')).toHaveLength(1);
    for (const file of ['out/a.txt', 'out/b.txt']) expect(writes(events, file)).toBe(1);
    expect(await fs.readFile(path.join(env.workspace, 'out/c.txt'), 'utf8')).toBe('C\n');
    await server.close();
  }, 90_000);
});

describe('Master Supervisor – Nutzerwunsch', () => {
  it('Benutzer fordert Wechsel an → Übergabe am nächsten kontrollierten Punkt, Validierung, Fortsetzung', async () => {
    const env = await project('huser');
    const server = await startScriptedModel(planScript(PLAN), { models: ['model-a', 'model-b'], delayMs: ({ model }) => (model === 'model-a' ? 300 : 0) });
    const run = await seed(env.repo, { providers: [provider('p1', server.url)], models: [testModel('p1', 'model-a', { qualityTier: 4 }), testModel('p1', 'model-b', { qualityTier: 3 })], run: { title: 'Wunsch', prompt: 'Erzeuge drei Dateien.' } });
    const done = runRunner(env, { AGENTIX_RUN_ID: run.id, ...keys('p1') });
    for (let i = 0; i < 200 && !(await env.repo.tasks(run.id).catch(() => [])).some((task) => task.status === 'completed' && !task.inputs?.root); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    await env.repo.updateRun(run.id, { 'control.modelSwitchRequest': { target: 'p1::model-b', at: new Date().toISOString() } });
    const result = await done;
    expect(result.code, result.output).toBe(0);
    expect((await state(env, run.id)).status).toBe('completed');
    const [handoff] = await records(env, run.id);
    expect(handoff.trigger).toBe('user-request');
    expect(handoff.toModel).toBe('p1::model-b');
    expect(handoff.validation?.passed).toBe(true);
    expect((await state(env, run.id)).control.modelSwitchRequest).toBeNull();
    const confirms = server.requests.filter((request) => request.model === 'model-b').flatMap((request) => toolResults(request.messages as never)).filter((item) => item.call?.name === 'confirm_handoff');
    expect(confirms.some((item) => item.content.startsWith('Übergabe bestätigt'))).toBe(true);
    await server.close();
  }, 90_000);
});
