/** Kleine Gratis-Limits (Groq-artig): 413 „Request too large“ → Grenze lernen, Anfrage verkleinern, am selben Modell weiterarbeiten. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { modelDocId, type ModelRecord, type Run } from '../../src/core/types';
import { buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel, toolResults } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });

describe('Anfragen passend zum Token-Limit', () => {
  it('verkleinert nach HTTP 413 und erledigt den Auftrag mit demselben Modell', async () => {
    const env = await makeEnv('budget'); cleanups.push(env.cleanup);
    const model = await startScriptedModel((messages) => {
      const results = toolResults(messages);
      if (!results.some((result) => result.call?.name === 'write_file')) return { calls: [{ name: 'write_file', args: { path: 'spiel.html', content: '<!doctype html><title>Spiel</title><canvas></canvas>' } }] };
      return { text: 'spiel.html erstellt.' };
    }, { models: ['m1'] });
    // Vorgeschalteter „Anbieter“: lehnt zu große Anfragen wie Groq mit 413 ab.
    const realRequests = model.requests;
    const { createServer } = await import('node:http');
    const proxy = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = JSON.parse(raw || '{}');
      const requested = Math.round((JSON.stringify({ m: body.messages, t: body.tools }).length) / 3.5) + Number(body.max_tokens ?? 0);
      if (req.url?.endsWith('/chat/completions') && requested > 8000) {
        res.writeHead(413, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: `Request too large for model \`m1\` in organization \`org_t\` service tier \`on_demand\` on tokens per minute (TPM): Limit 8000, Requested ${requested}, please reduce your message size and try again.`, type: 'tokens', code: 'rate_limit_exceeded' } }));
        return;
      }
      const upstream = await fetch(`${model.url}${req.url!.replace(/^\/v1/, '')}`, { method: req.method, headers: { 'content-type': 'application/json' }, body: req.method === 'POST' ? raw : undefined });
      res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' }).end(Buffer.from(await upstream.arrayBuffer()));
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(proxy.address() as { port: number }).port}/v1`;
    const run = await seed(env.repo, { providers: [{ id: 'custom_b', templateId: 'custom', label: 'B', baseUrl: url, freeConfirmed: true, secretName: 'CUSTOM_B_API_KEY' }], models: [testModel('custom_b', 'm1')], run: { title: 'Spiel', prompt: 'Baue einen 2D-Plattformer als einzelne HTML-Datei spiel.html.' } });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_B_API_KEY: 'x' });
    expect(result.code, result.output).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status, state.error ?? state.waitingReason ?? '').toBe('completed');
    expect(await fs.readFile(path.join(env.workspace, 'spiel.html'), 'utf8')).toContain('<canvas>');
    // Gelernte Grenze am Modell gespeichert, spätere Anfragen kleiner und mit begrenzter Antwortlänge
    const stored = (await env.repo.store.get<ModelRecord>(env.repo.path('models', modelDocId('custom_b::m1'))))!.data;
    expect(stored.tokenBudget?.perMinute).toBe(8000);
    expect(realRequests.length).toBeGreaterThanOrEqual(2);
    for (const request of realRequests) expect(request.maxTokens ?? 0).toBeLessThanOrEqual(2000);
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await model.close();
  }, 90_000);
});
