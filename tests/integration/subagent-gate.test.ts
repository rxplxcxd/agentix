/** Subagents nur, wenn sie Ressourcen schonen: bei knappem, vom Anbieter gemeldeten Kontingent erledigt der Hauptagent selbst. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types';
import { allEvents, buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel, toolResults } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });

describe('Ressourcenbewusste Subagents', () => {
  it('lehnt einen Subagent bei knappem Kontingent ab – der Hauptagent arbeitet selbst weiter', async () => {
    const env = await makeEnv('gate'); cleanups.push(env.cleanup);
    const model = await startScriptedModel((messages) => {
      const results = toolResults(messages);
      const spawn = results.find((result) => result.call?.name === 'spawn_subagent');
      if (!spawn) return { calls: [{ name: 'spawn_subagent', args: { role: 'research', instructions: 'Recherchiere X' } }] };
      if (!results.some((result) => result.call?.name === 'write_file')) return { calls: [{ name: 'write_file', args: { path: 'x.md', content: String(spawn.content).slice(0, 200) } }] };
      return { text: 'Selbst erledigt.' };
    }, { models: ['m1'], remaining: 10, limit: 20 });
    const run = await seed(env.repo, { providers: [{ id: 'custom_g', templateId: 'custom', label: 'G', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_G_API_KEY' }], models: [testModel('custom_g', 'm1')], run: { title: 'Gate', prompt: 'Recherchiere X.' } });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_G_API_KEY: 'x' });
    expect(result.code, result.output).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('completed');
    expect(state.stats.subagents ?? 0).toBe(0);
    const titles = (await allEvents(env.repo, run.id)).map((event) => event.title);
    expect(titles.some((title) => title.startsWith('Kein Subagent gestartet: Kontingent knapp'))).toBe(true);
    await model.close();
  }, 90_000);
});
