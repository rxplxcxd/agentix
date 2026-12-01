/** Chat über den Worker: Anbieter ohne Browser-Zugriff antworten stellvertretend – ein Aufruf, keine Werkzeuge. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatMessage, Run } from '../../src/core/types';
import { buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });

describe('Chat-Antwort über den Worker', () => {
  it('beantwortet die Nachricht mit dem gewählten Modell und schreibt sie in den Chat', async () => {
    const env = await makeEnv('relay'); cleanups.push(env.cleanup);
    const model = await startScriptedModel((messages) => ({ text: `Echo: ${String(messages.at(-1)?.content)}` }), { models: ['m1'] });
    const run = await seed(env.repo, {
      providers: [{ id: 'custom_r', templateId: 'custom', label: 'R', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_R_API_KEY' }],
      models: [testModel('custom_r', 'm1')],
      run: { title: 'Chat · Hallo', prompt: 'Hallo', chatId: 'c1', chatRelay: { modelKey: 'custom_r::m1', messages: [{ role: 'system', content: 'Sei kurz.' }, { role: 'user', content: 'Hallo' }] } },
    });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_R_API_KEY: 'x' });
    expect(result.code, result.output).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status, JSON.stringify(state.error)).toBe('completed');
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0].tools ?? []).toHaveLength(0);
    const answer = (await env.repo.store.get<ChatMessage>(env.repo.path('chats', 'c1', 'messages', `run_${run.id}`)))?.data;
    expect(answer?.text).toBe('Echo: Hallo');
    expect(answer?.relay).toBe(true);
    expect(answer?.status).toBe('done');
    await model.close();
  }, 60_000);

  it('meldet ein nicht verfügbares Modell als Fehler im Chat statt einen Agenten zu starten', async () => {
    const env = await makeEnv('relay-missing'); cleanups.push(env.cleanup);
    const model = await startScriptedModel(() => ({ text: 'nie' }), { models: ['m1'] });
    const run = await seed(env.repo, {
      providers: [{ id: 'custom_r', templateId: 'custom', label: 'R', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_R_API_KEY' }],
      models: [testModel('custom_r', 'm1')],
      run: { title: 'Chat · x', prompt: 'x', chatId: 'c2', chatRelay: { modelKey: 'custom_r::gibt-es-nicht', messages: [{ role: 'user', content: 'x' }] } },
    });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_R_API_KEY: 'x' });
    expect(result.code, result.output).toBe(0);
    expect(((await env.repo.run(run.id))!.data as Run).status).toBe('failed');
    expect(model.requests).toHaveLength(0);
    const answer = (await env.repo.store.get<ChatMessage>(env.repo.path('chats', 'c2', 'messages', `run_${run.id}`)))?.data;
    expect(answer?.status).toBe('error');
    expect(answer?.error).toContain('nicht verfügbar');
    await model.close();
  }, 60_000);
});
