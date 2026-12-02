/**
 * Automationen mit echtem Worker-Prozess und Home-Assistant-Test-Doppelgänger (lokaler HTTP-Server mit der echten
 * REST-Schnittstelle /api/states und /api/services). Prüft Zustandsauslöser, Bedingung, Gerätesteuerung, Freigabe,
 * Fortsetzung nach Neustart, Verlauf und Token-Schutz.
 */
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkflowAutomation } from '../../runner/automations';
import { buildRunner, makeEnv, runRunner } from '../helpers/harness';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });

async function fakeHomeAssistant() {
  const states: Record<string, string> = { 'person.ich': 'not_home', 'light.wohnzimmer': 'off' };
  const calls: Array<{ service: string; body: Record<string, unknown> }> = []; const auth: string[] = [];
  const server = http.createServer((req, res) => {
    auth.push(String(req.headers.authorization));
    if (req.headers.authorization !== 'Bearer ha-geheim') { res.writeHead(401).end(); return; }
    const state = req.url?.match(/^\/api\/states\/(.+)$/);
    if (req.method === 'GET' && state) { const entity = decodeURIComponent(state[1]); if (!(entity in states)) { res.writeHead(404).end(); return; } res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ entity_id: entity, state: states[entity], attributes: { friendly_name: entity } })); return; }
    const service = req.url?.match(/^\/api\/services\/(\w+)\/(\w+)$/);
    if (req.method === 'POST' && service) { let data = ''; req.on('data', (chunk) => { data += chunk; }); req.on('end', () => { calls.push({ service: `${service[1]}.${service[2]}`, body: JSON.parse(data) }); if (service[2] === 'turn_on') states[JSON.parse(data).entity_id] = 'on'; res.writeHead(200, { 'Content-Type': 'application/json' }).end('[]'); }); return; }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, states, calls, auth };
}

describe('Automationen im Worker', () => {
  it('Home Assistant: Zustandswechsel löst aus, Bedingung prüft Licht, schaltet ein; Freigabe pausiert und setzt fort', async () => {
    const env = await makeEnv('auto'); cleanups.push(env.cleanup);
    const ha = await fakeHomeAssistant();
    const now = new Date().toISOString();
    const light: WorkflowAutomation = { id: 'a_licht', title: 'Licht beim Heimkommen', prompt: '', modes: [], projectId: null, schedule: { kind: 'interval', hours: 1 }, enabled: true, nextRunAt: null, lastRunAt: null, lastRunId: null, createdAt: now, updatedAt: now,
      workflow: { version: 1, trigger: { kind: 'ha-state', entity: 'person.ich', to: 'home' }, steps: [
        { id: 's1', type: 'ha-get', entity: 'light.wohnzimmer', saveAs: 'lampe' },
        { id: 's2', type: 'if', when: { match: 'all', items: [{ left: '{{lampe.state}}', op: '==', right: 'off' }] }, then: [{ id: 's3', type: 'ha-call', domain: 'light', service: 'turn_on', entity: 'light.wohnzimmer', data: { brightness_pct: '50' } }], else: [] },
      ] } };
    const approval: WorkflowAutomation = { ...light, id: 'a_frage', title: 'Mit Rückfrage', runRequestedAt: now,
      workflow: { version: 1, trigger: { kind: 'manual' }, steps: [{ id: 'q', type: 'approval', question: 'Licht ausschalten?' }, { id: 'off', type: 'ha-call', domain: 'light', service: 'turn_off', entity: 'light.wohnzimmer' }] } };
    await env.repo.store.commit([
      { type: 'set', path: env.repo.path('settings', 'main'), data: { costPolicy: { zeroCostMode: true, policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false }, updatedAt: now } },
      { type: 'set', path: env.repo.path('integrations', 'ha'), data: { id: 'ha', catalogId: 'home-assistant', enabled: true, config: { ha_url: ha.url }, updatedAt: now } },
      { type: 'set', path: env.repo.path('automations', light.id), data: light as unknown as Record<string, unknown> },
      { type: 'set', path: env.repo.path('automations', approval.id), data: approval as unknown as Record<string, unknown> },
    ]);
    const secrets = { AGENTIX_SECRET_INT_HOME_ASSISTANT_HA_TOKEN: 'ha-geheim', AGENTIX_ALLOW_PRIVATE_FETCH: '1' };
    const get = async (id: string) => (await env.repo.store.get<WorkflowAutomation>(env.repo.path('automations', id)))!.data;

    // Lauf 1: Zustand merken (kein Auslösen); Freigabe-Workflow wartet
    let result = await runRunner(env, secrets);
    expect(result.code, result.output).toBe(0);
    expect(ha.calls).toEqual([]);
    expect((await get('a_licht')).triggerState, result.output).toEqual({ state: 'not_home' });
    const waiting = await get('a_frage');
    expect(waiting.execution).toMatchObject({ status: 'waiting', waiting: { kind: 'approval', question: 'Licht ausschalten?' } });

    // Lauf 2: Person kommt heim → Licht an (Bedingung: war aus)
    ha.states['person.ich'] = 'home';
    result = await runRunner(env, secrets);
    expect(ha.calls).toEqual([{ service: 'light.turn_on', body: { entity_id: 'light.wohnzimmer', brightness_pct: 50 } }]);
    const done = await get('a_licht');
    expect(done.history?.[0]).toMatchObject({ status: 'completed', trigger: 'person.ich: not_home → home' });
    expect(done.history?.[0].steps.map((step) => step.status)).toEqual(['ok', 'ok', 'ok']);

    // Lauf 3: Freigabe erteilt → setzt am Freigabeschritt fort und schaltet aus
    await env.repo.store.commit([{ type: 'update', path: env.repo.path('automations', 'a_frage'), data: { approvals: { q: true } } }]);
    result = await runRunner(env, secrets);
    expect(ha.calls.at(-1)).toEqual({ service: 'light.turn_off', body: { entity_id: 'light.wohnzimmer' } });
    const resumed = await get('a_frage');
    expect(resumed.execution).toBeNull();
    expect(resumed.history?.[0].status).toBe('completed');
    // Token nur im Header an Home Assistant, nie im Log
    expect(ha.auth.every((value) => value === 'Bearer ha-geheim')).toBe(true);
    expect(result.output).not.toContain('ha-geheim');
  }, 120_000);
});
