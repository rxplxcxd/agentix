/** Freigaben, Zero-Cost-Blockade und automatischer Modellwechsel – jeweils mit echtem Runner-Prozess. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types';
import { allEvents, buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel, toolResults } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });

describe('Freigaben für destruktive Aktionen', () => {
  it('wartet auf Freigabe, beendet den Worker kontrolliert und führt nach Zustimmung genau einmal aus', async () => {
    const env = await makeEnv('approval'); cleanups.push(env.cleanup);
    await fs.writeFile(path.join(env.workspace, 'obsolete.txt'), 'alt');
    const model = await startScriptedModel((messages) => {
      const results = toolResults(messages);
      const resumed = messages.some((message) => String(message.content).includes('nach Freigabe ausgeführt'));
      if (!resumed && !results.some((result) => result.call?.name === 'delete_file')) return { calls: [{ name: 'delete_file', args: { path: 'obsolete.txt' } }] };
      return { text: 'Datei entfernt.' };
    });
    const run = await seed(env.repo, { providers: [{ id: 'custom_t', templateId: 'custom', label: 'T', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_T_API_KEY' }], models: [testModel('custom_t', 'scripted-1')], run: { title: 'Aufräumen', prompt: 'Lösche obsolete.txt' } });
    const first = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_T_API_KEY: 'x', AGENTIX_APPROVAL_WAIT_MS: '1500' });
    expect(first.code).toBe(0);
    let state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('waiting');
    expect(state.pendingApproval?.tool).toBe('delete_file');
    expect(state.waitingReason).toContain('Freigabe');
    expect(await fs.readFile(path.join(env.workspace, 'obsolete.txt'), 'utf8')).toBe('alt'); // nichts ohne Freigabe gelöscht
    // Nutzer stimmt in der App zu
    await env.repo.updateRun(run.id, { [`control.approvals.${state.pendingApproval!.callId}`]: 'approved', status: 'ready' });
    const second = await runRunner(env, { CUSTOM_T_API_KEY: 'x' });
    expect(second.code).toBe(0);
    state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('completed');
    expect(state.pendingApproval).toBeNull();
    await expect(fs.access(path.join(env.workspace, 'obsolete.txt'))).rejects.toThrow();
    const events = await allEvents(env.repo, run.id);
    expect(events.some((event) => event.kind === 'approval' && event.title.startsWith('Freigabe erforderlich'))).toBe(true);
    expect(events.some((event) => event.kind === 'approval' && event.title.startsWith('Freigabe erteilt'))).toBe(true);
    expect(events.filter((event) => event.kind === 'file' && event.file?.op === 'delete')).toHaveLength(1);
    await model.close();
  }, 60_000);
});

describe('Zero-Cost-Modus', () => {
  it('blockiert kostenpflichtige Modelle vor jedem Netzwerkaufruf und pausiert verständlich', async () => {
    const env = await makeEnv('paid'); cleanups.push(env.cleanup);
    const paid = await startScriptedModel(() => ({ text: 'darf nie aufgerufen werden' }));
    const run = await seed(env.repo, { providers: [{ id: 'openai', templateId: 'openai', label: 'OpenAI', baseUrl: paid.url, freeConfirmed: true, secretName: 'OPENAI_API_KEY' }], models: [testModel('openai', 'gpt-5', { costClass: 'paid', qualityTier: 5 })], run: { title: 'Paid', prompt: 'Hallo' } });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, OPENAI_API_KEY: 'sk-test' });
    expect(result.code).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('waiting');
    expect(state.waitingReason).toMatch(/kostenpflichtig/);
    expect(paid.requests).toHaveLength(0);
    await paid.close();
  }, 60_000);
});

describe('Intelligenter Free-Tier-Scheduler', () => {
  it('wechselt bei HTTP 429 auf ein gleichwertiges kostenloses Modell und wartet, wenn keines übrig ist', async () => {
    const env = await makeEnv('ratelimit'); cleanups.push(env.cleanup);
    const server = await startScriptedModel((messages, meta) => {
      if (meta.model === 'model-a') return { httpStatus: 429, retryAfterSec: 3600 };
      if (toolResults(messages).length === 0) return { calls: [{ name: 'write_file', args: { path: 'ok.txt', content: 'ok' } }] };
      return { text: 'Erledigt mit Ersatzmodell.' };
    }, { models: ['model-a', 'model-b'] });
    const run = await seed(env.repo, {
      providers: [{ id: 'custom_r', templateId: 'custom', label: 'R', baseUrl: server.url, freeConfirmed: true, secretName: 'CUSTOM_R_API_KEY' }],
      models: [testModel('custom_r', 'model-a', { qualityTier: 5 }), testModel('custom_r', 'model-b', { qualityTier: 3 }), testModel('custom_r', 'chat-only', { capabilities: ['chat'], qualityTier: 5 })],
      run: { title: 'Ratelimit', prompt: 'Schreibe ok.txt' },
    });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_R_API_KEY: 'x' });
    expect(result.code).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('completed');
    const events = await allEvents(env.repo, run.id);
    expect(events.some((event) => event.kind === 'resource' && event.title.includes('Anbieterlimit erreicht'))).toBe(true);
    expect(events.some((event) => event.kind === 'model' && event.title.startsWith('Modellwechsel') && event.title.includes('model-b'))).toBe(true);
    // Ein Modell ohne Tool Calling wurde trotz höherer Qualität nie als Ersatz verwendet
    expect(server.requests.some((request) => request.model === 'chat-only')).toBe(false);
    expect(await fs.readFile(path.join(env.workspace, 'ok.txt'), 'utf8')).toBe('ok');

    // Zweiter Auftrag: model-a ist laut Verbrauchsbuch bis zum Reset gesperrt, model-b liefert nun ebenfalls 429
    const run2 = await seed(env.repo, { providers: [{ id: 'custom_r', templateId: 'custom', label: 'R', baseUrl: server.url, freeConfirmed: true, secretName: 'CUSTOM_R_API_KEY' }], models: [testModel('custom_r', 'model-a', { qualityTier: 5 }), testModel('custom_r', 'model-b', { qualityTier: 3 })], run: { title: 'Wartet', prompt: 'x' } });
    const blocked = await startScriptedModel(() => ({ httpStatus: 429, retryAfterSec: 600 }), { models: ['model-a', 'model-b'] });
    await env.repo.store.commit([{ type: 'update', path: env.repo.path('providers', 'custom_r'), data: { baseUrl: blocked.url } }]);
    const result2 = await runRunner(env, { AGENTIX_RUN_ID: run2.id, CUSTOM_R_API_KEY: 'x' });
    expect(result2.code).toBe(0);
    const waiting = (await env.repo.run(run2.id))!.data as Run;
    expect(waiting.status).toBe('waiting');
    expect(waiting.nextWakeAt).not.toBeNull();
    expect(Date.parse(waiting.nextWakeAt!)).toBeGreaterThan(Date.now());
    const checkpoints = await env.repo.checkpoints(run2.id);
    expect(checkpoints.length).toBeGreaterThan(0); // vor der Pause gesichert
    await server.close(); await blocked.close();
  }, 90_000);
});
