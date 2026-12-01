/** Laufende Agenten steuern: Anweisung während der Arbeit erreicht den Agenten am nächsten kontrollierten Punkt. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types';
import { allEvents, buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel, toolResults } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });

describe('Anweisungen an laufende Agenten', () => {
  it('übernimmt eine Anweisung während der Arbeit, quittiert sie und setzt sie um', async () => {
    const env = await makeEnv('steer'); cleanups.push(env.cleanup);
    const model = await startScriptedModel((messages) => {
      const results = toolResults(messages);
      const instruction = messages.find((message) => message.role === 'user' && String(message.content).includes('Neue Anweisung des Nutzers'));
      const wrote = (file: string) => results.some((result) => result.call?.name === 'write_file' && result.call.args.path === file);
      if (!wrote('a.txt')) return { calls: [{ name: 'write_file', args: { path: 'a.txt', content: 'A' } }] };
      if (instruction && !wrote('extra.txt')) return { calls: [{ name: 'write_file', args: { path: 'extra.txt', content: 'gewünscht' } }] };
      if (results.length < 6 && !instruction) return { calls: [{ name: 'report_status', args: { message: `Arbeite weiter (${results.length})` } }] };
      return { text: instruction ? 'Fertig, inklusive extra.txt.' : 'Fertig.' };
    }, { models: ['m1'], delayMs: 350 });
    const run = await seed(env.repo, { providers: [{ id: 'custom_s', templateId: 'custom', label: 'S', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_S_API_KEY' }], models: [testModel('custom_s', 'm1')], run: { title: 'Steuern', prompt: 'Schreibe a.txt.' } });
    const done = runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_S_API_KEY: 'x', AGENTIX_CONTROL_CHECK_MS: '150' });
    for (let i = 0; i < 100 && model.requests.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    await env.repo.updateRun(run.id, { 'control.instructions.ins1': { text: 'Lege zusätzlich extra.txt an.', at: new Date().toISOString() } });
    const result = await done;
    expect(result.code, result.output).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('completed');
    expect(state.control.instructionsHandled?.ins1).toBeTruthy();
    expect(await fs.readFile(path.join(env.workspace, 'extra.txt'), 'utf8')).toBe('gewünscht');
    const events = await allEvents(env.repo, run.id);
    expect(events.some((event) => event.title.startsWith('Anweisung übernommen: Lege zusätzlich extra.txt an.'))).toBe(true);
    // genau einmal übernommen
    expect(model.requests.filter((request) => JSON.stringify(request.messages).includes('extra.txt an.')).length).toBeGreaterThan(0);
    expect(model.requests.at(-1)!.messages.filter((message) => String(message.content).includes('Neue Anweisung des Nutzers'))).toHaveLength(1);
    await model.close();
  }, 60_000);
});
