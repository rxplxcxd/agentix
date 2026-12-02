/**
 * Vorher/Nachher-Vergleich identischer Agentenaufträge: gemessen werden die tatsächlich beim (Test-)Anbieter
 * eingehenden Request-Bodys, nicht interne Schätzungen. „vorher“ = AGENTIX_TOOL_DISCLOSURE=all (alle Werkzeuge je Aufruf).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types';
import { buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel, toolResults, type Script } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });

/** Lädt ein Werkzeug wie ein echtes Modell: nur aufrufen, wenn es angeboten wird – sonst erst entdecken. */
const need = (meta: { tools: string[] }, name: string, args: Record<string, unknown>) => (meta.tools.includes(name) ? { calls: [{ name, args }] } : { calls: [{ name: 'discover_tools', args: { names: [name] } }] });

const SCENARIOS: Array<{ id: string; prompt: string; script: Script; check: (ws: string) => Promise<void>; minSaving?: number }> = [
  {
    id: 'coding', prompt: 'Lege src/sum.js mit einer Summenfunktion an und prüfe sie mit node.',
    script: (messages, meta) => {
      const done = (name: string) => toolResults(messages).some((result) => result.call?.name === name);
      if (!done('write_file')) return need(meta, 'write_file', { path: 'src/sum.js', content: 'module.exports = (a, b) => a + b;\n' });
      if (!done('run_command')) return need(meta, 'run_command', { command: 'node', args: ['-e', "console.log(require('./src/sum.js')(2, 3))"] });
      return { text: 'sum.js erstellt und geprüft (Ausgabe 5).' };
    },
    check: async (ws) => expect(await fs.readFile(path.join(ws, 'src/sum.js'), 'utf8')).toContain('a + b'),
  },
  {
    id: 'mehrstufig', prompt: 'Schreibe zwei Notizen, packe sie in ein ZIP-Archiv und prüfe das Archiv.',
    script: (messages, meta) => {
      const results = toolResults(messages);
      const count = (name: string) => results.filter((result) => result.call?.name === name && !String(result.content).startsWith('Fehler')).length;
      if (count('write_file') < 2) return need(meta, 'write_file', { path: `notes/n${count('write_file') + 1}.md`, content: `# Notiz ${count('write_file') + 1}\n` });
      if (!count('archive_create')) return need(meta, 'archive_create', { paths: ['notes'], output: 'out/notes.zip' });
      if (!count('archive_verify')) return need(meta, 'archive_verify', { path: 'out/notes.zip' });
      return { text: 'Archiv out/notes.zip mit 2 Notizen erstellt und geprüft.' };
    },
    check: async (ws) => expect((await fs.stat(path.join(ws, 'out/notes.zip'))).size).toBeGreaterThan(100),
  },
  {
    id: 'discovery', prompt: 'Vergleiche a.txt und b.txt und berichte die Unterschiede.',
    script: (messages, meta) => {
      const results = toolResults(messages);
      const done = (name: string) => results.some((result) => result.call?.name === name);
      if (!done('write_file')) return { calls: [{ name: 'write_file', args: { path: 'a.txt', content: 'eins\nzwei\n' } }, { name: 'write_file', args: { path: 'b.txt', content: 'eins\ndrei\n' } }] };
      // Kein Name bekannt: Suche in Worten, wie ein Modell es täte.
      if (!meta.tools.includes('diff_files')) return { calls: [{ name: 'discover_tools', args: { query: 'zwei Dateien vergleichen Unterschiede diff' } }] };
      if (!done('diff_files')) return { calls: [{ name: 'diff_files', args: { a: 'a.txt', b: 'b.txt' } }] };
      return { text: `Unterschied gefunden: ${String(results.find((result) => result.call?.name === 'diff_files')?.content).includes('drei') ? 'zwei → drei' : 'unbekannt'}` };
    },
    check: async () => undefined,
    minSaving: 0.25, // ein zusätzlicher Discovery-Schritt bei einem sehr kurzen Auftrag
  },
];

async function runScenario(scenario: typeof SCENARIOS[number], mode: 'all' | 'progressive') {
  const env = await makeEnv(`bench-${scenario.id}-${mode}`); cleanups.push(env.cleanup);
  const model = await startScriptedModel(scenario.script, { models: ['m1'] });
  const run = await seed(env.repo, { providers: [{ id: 'custom_x', templateId: 'custom', label: 'X', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_X_API_KEY' }], models: [testModel('custom_x', 'm1')], run: { title: scenario.id, prompt: scenario.prompt } });
  const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_X_API_KEY: 'x', ...(mode === 'all' ? { AGENTIX_TOOL_DISCLOSURE: 'all' } : {}) });
  expect(result.code, result.output).toBe(0);
  const state = (await env.repo.run(run.id))!.data as Run;
  expect(state.status, `${mode}: ${state.error ?? state.waitingReason ?? ''}`).toBe('completed');
  await scenario.check(env.workspace);
  const bytes = model.requests.reduce((sum, request) => sum + request.chars, 0);
  await model.close();
  return { calls: model.requests.length, bytes, perCall: Math.round(bytes / model.requests.length), firstTools: model.requests[0].tools.length, tokenStats: state.tokenStats };
}

describe('Token-Benchmark: identische Aufträge vorher/nachher', () => {
  for (const scenario of SCENARIOS) {
    it(`${scenario.id}: gleiche Ergebnisse, deutlich weniger übertragene Daten`, async () => {
      const before = await runScenario(scenario, 'all');
      const after = await runScenario(scenario, 'progressive');
      const saving = 1 - after.bytes / before.bytes;
      console.log(`BENCH ${scenario.id} vorher=${before.calls} Aufrufe/${before.bytes} B (${before.perCall} B/Aufruf, ${before.firstTools} Werkzeuge) nachher=${after.calls} Aufrufe/${after.bytes} B (${after.perCall} B/Aufruf, ${after.firstTools} Werkzeuge) Ersparnis=${Math.round(saving * 100)}% gespart(Schätzung)=${after.tokenStats?.savedTools} Tok`);
      expect(after.firstTools).toBeLessThan(before.firstTools / 2);
      expect(saving).toBeGreaterThan(scenario.minSaving ?? 0.4);
      expect(after.tokenStats?.requestBytes).toBeGreaterThan(0);
    }, 120_000);
  }
});
