/** Evidenzbasierter Abschluss: deterministische Prüfung erkennt kaputte Ergebnisse und erzwingt eine Reparatur. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types';
import { allEvents, buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel, toolResults } from '../helpers/scriptedModel';
import { inlineScripts, verdictOf } from '../../runner/validation';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });

const BROKEN = '<!doctype html><html><body><canvas id="c"></canvas><script>function loop( { requestAnimationFrame(loop) }</script></body></html>';
const FIXED = '<!doctype html><html><body><canvas id="c"></canvas><script>function loop() { requestAnimationFrame(loop); } loop();</script></body></html>';

describe('Ergebnisprüfung ohne KI', () => {
  it('Hilfsfunktionen: Inline-Skripte und Gesamturteil', () => {
    expect(inlineScripts('<script src="a.js"></script><script type="application/json">{}</script><script>let a=1</script>')).toEqual(['let a=1']);
    expect(verdictOf([])).toBe('unverifiable');
    expect(verdictOf([{ id: 'a', label: 'a', status: 'passed', detail: '', durationMs: 0 }, { id: 'b', label: 'b', status: 'failed', detail: '', durationMs: 0 }])).toBe('partial');
  });

  it('erkennt einen Syntaxfehler im Spiel, lässt reparieren und schließt erst danach verifiziert ab', async () => {
    const env = await makeEnv('validate'); cleanups.push(env.cleanup);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: env.workspace });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: env.workspace });
    const model = await startScriptedModel((messages) => {
      const repair = messages.some((message) => message.role === 'user' && String(message.content).startsWith('Automatische Prüfung'));
      const writes = toolResults(messages).filter((result) => result.call?.name === 'write_file').length;
      if (!writes) return { calls: [{ name: 'write_file', args: { path: 'spiel.html', content: BROKEN } }] };
      if (repair && writes === 1) return { calls: [{ name: 'write_file', args: { path: 'spiel.html', content: FIXED } }] };
      return { text: 'spiel.html fertig.' };
    }, { models: ['m1'] });
    const run = await seed(env.repo, { providers: [{ id: 'custom_v', templateId: 'custom', label: 'V', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_V_API_KEY' }], models: [testModel('custom_v', 'm1')], run: { title: 'Spiel', prompt: 'Baue ein Canvas-Spiel in spiel.html.' } });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_V_API_KEY: 'x' });
    expect(result.code, result.output).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('completed');
    expect(state.validation?.verdict).toBe('verified');
    expect(await fs.readFile(path.join(env.workspace, 'spiel.html'), 'utf8')).toBe(FIXED);
    const titles = (await allEvents(env.repo, run.id)).map((event) => event.title);
    expect(titles).toContain('Prüfung nicht bestanden – Reparaturversuch 1/2.');
    expect(titles.some((title) => /^Automatische Prüfung: 1\/1 bestanden/.test(title))).toBe(true);
    await model.close();
  }, 90_000);
});
