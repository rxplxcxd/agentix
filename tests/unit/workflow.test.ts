import { describe, expect, it } from 'vitest';
import { compare, evaluate, newExecution, render, runWorkflow, validateWorkflow, type ExecutionState, type WorkflowDef, type WorkflowHost } from '../../src/core/workflow';
import { WORKFLOW_TEMPLATES } from '../../src/core/workflowTemplates';

function host(over: Partial<WorkflowHost> & { clock?: { now: Date }; states?: Record<string, string>; approvals?: Record<string, boolean> } = {}) {
  const calls: string[] = []; const saved: ExecutionState[] = [];
  const clock = over.clock ?? { now: new Date('2026-12-02T21:30:00Z') }; // 22:30 Berlin
  const h: WorkflowHost = {
    now: () => clock.now,
    haGet: async (entity) => { calls.push(`get ${entity}`); return { state: over.states?.[entity] ?? 'off', attributes: { brightness: 0 } }; },
    haCall: async (domain, service, data) => { calls.push(`${domain}.${service} ${JSON.stringify(data)}`); return 'ok'; },
    http: async (method, url) => { calls.push(`${method} ${url}`); if (url.includes('kaputt')) return { status: 503, text: 'down' }; return { status: 200, text: '{"ok":true,"items":["a","b","c"]}' }; },
    notify: async (title, body) => { calls.push(`notify ${title}: ${body}`); return 'gesendet'; },
    aiDecide: async (question, options) => { calls.push(`ai ${question}`); return over.aiAnswer ?? options[0]; },
    startAgent: async (prompt) => { calls.push(`agent ${prompt}`); return 'run_1'; },
    loadSubflow: async () => null,
    approved: (id) => over.approvals?.[id] ?? null,
    save: async (state) => { saved.push(JSON.parse(JSON.stringify(state))); },
    ...over,
  } as WorkflowHost;
  return { h, calls, saved, clock };
}
declare module '../../src/core/workflow' { interface WorkflowHost { aiAnswer?: string } }

describe('Workflow-Engine', () => {
  it('Vorlagen und Vergleich: Uhrzeiten, Zahlen, Text', () => {
    expect(render('Hallo {{name}} – {{a.b}}', { name: 'Ada', a: { b: 3 } })).toBe('Hallo Ada – 3');
    expect(compare('22:30', '>=', '22:00')).toBe(true);
    expect(compare('9', '<', '10')).toBe(true); // numerisch, nicht als Text
    expect(compare('Off', '==', 'off')).toBe(true);
    expect(compare('', 'empty')).toBe(true);
    expect(evaluate({ match: 'any', items: [{ left: '1', op: '==', right: '2' }, { left: 'a', op: 'contains', right: 'A' }] }, {})).toBe(true);
  });

  it('Smart-Home-Vorlage: Licht aus und nach 22 Uhr → gedimmt einschalten', async () => {
    const template = WORKFLOW_TEMPLATES.find((item) => item.id === 'evening-light')!.def;
    expect(validateWorkflow(template)).toEqual([]);
    const { h, calls } = host();
    const state = await runWorkflow(template, h, newExecution('a1', template, 'test', false, h.now()));
    expect(state.status).toBe('completed');
    expect(calls).toEqual(['get light.wohnzimmer', 'light.turn_on {"entity_id":"light.wohnzimmer","brightness_pct":25}']);
  });

  it('Licht schon an → nichts tun; tagsüber → hell', async () => {
    const template = WORKFLOW_TEMPLATES.find((item) => item.id === 'evening-light')!.def;
    const on = host({ states: { 'light.wohnzimmer': 'on' } });
    await runWorkflow(template, on.h, newExecution('a1', template, 'test', false, on.h.now()));
    expect(on.calls).toEqual(['get light.wohnzimmer']);
    const day = host({ clock: { now: new Date('2026-12-02T11:00:00Z') } });
    await runWorkflow(template, day.h, newExecution('a1', template, 'test', false, day.h.now()));
    expect(day.calls.at(-1)).toContain('"brightness_pct":80');
  });

  it('Probelauf führt keine Nebenwirkungen aus, protokolliert aber jeden Schritt', async () => {
    const template = WORKFLOW_TEMPLATES.find((item) => item.id === 'evening-light')!.def;
    const { h, calls } = host();
    const state = await runWorkflow(template, h, newExecution('a1', template, 'test', true, h.now()));
    expect(calls).toEqual(['get light.wohnzimmer']); // lesen ja, schalten nein
    expect(state.log.find((entry) => entry.status === 'simulated')?.detail).toContain('würde ausführen: light.turn_on(light.wohnzimmer)');
  });

  it('Verzögerung pausiert mit Zeitpunkt und setzt am selben Schritt fort (Zustand überlebt Neustart)', async () => {
    const def: WorkflowDef = { version: 1, trigger: { kind: 'manual' }, steps: [
      { id: 'a', type: 'set', name: 'x', value: '1' },
      { id: 'b', type: 'delay', minutes: 30 },
      { id: 'c', type: 'notify', title: 'Fertig', body: 'x={{x}}' },
    ] };
    const first = host();
    const paused = await runWorkflow(def, first.h, newExecution('a1', def, 'test', false, first.h.now()));
    expect(paused.status).toBe('waiting');
    expect(paused.waiting).toMatchObject({ kind: 'delay', until: '2026-12-02T22:00:00.000Z' });
    expect(first.calls).toEqual([]);
    // „Neuer Worker“: gespeicherter Zustand, 31 min später
    const restored = JSON.parse(JSON.stringify(first.saved.at(-1))) as ExecutionState;
    const later = host({ clock: { now: new Date('2026-12-02T22:01:00Z') } });
    const done = await runWorkflow(def, later.h, restored);
    expect(done.status).toBe('completed');
    expect(later.calls).toEqual(['notify Fertig: x=1']);
  });

  it('Freigabe: wartet, nach Zustimmung weiter, bei Ablehnung gestoppt', async () => {
    const template = WORKFLOW_TEMPLATES.find((item) => item.id === 'approval-cleanup')!.def;
    const ask = host();
    const waiting = await runWorkflow(template, ask.h, newExecution('a1', template, 'test', false, ask.h.now()));
    expect(waiting.waiting).toMatchObject({ kind: 'approval', stepId: 's1' });
    const yes = host({ approvals: { s1: true } });
    expect((await runWorkflow(template, yes.h, JSON.parse(JSON.stringify(waiting)))).status).toBe('completed');
    expect(yes.calls[0]).toMatch(/^agent Liste alle Branches/);
    const no = host({ approvals: { s1: false } });
    const stopped = await runWorkflow(template, no.h, JSON.parse(JSON.stringify(waiting)));
    expect(stopped).toMatchObject({ status: 'stopped', error: 'Freigabe abgelehnt' });
    expect(no.calls).toEqual([]);
  });

  it('Parallel, Schleife, Wiederholungen und Fehlerbehandlung', async () => {
    const def: WorkflowDef = { version: 1, trigger: { kind: 'manual' }, steps: [
      { id: 'p', type: 'parallel', branches: [[{ id: 'p1', type: 'http', method: 'GET', url: 'https://a.example', saveAs: 'a' }], [{ id: 'p2', type: 'http', method: 'GET', url: 'https://b.example', saveAs: 'b' }]] },
      { id: 'l', type: 'loop', over: 'a.body.items', as: 'eintrag', steps: [{ id: 'l1', type: 'notify', title: 'Eintrag', body: '{{eintrag}}' }] },
      { id: 'k', type: 'http', method: 'GET', url: 'https://kaputt.example', saveAs: 'k', retries: 1, onError: 'continue' },
      { id: 'z', type: 'notify', title: 'Ende', body: 'k={{k.status}}' },
    ] };
    expect(validateWorkflow(def)).toEqual([]);
    const { h, calls } = host();
    const state = await runWorkflow(def, h, newExecution('a1', def, 'test', false, h.now()));
    expect(state.status).toBe('completed');
    expect(calls.filter((call) => call.startsWith('notify Eintrag'))).toEqual(['notify Eintrag: a', 'notify Eintrag: b', 'notify Eintrag: c']);
    expect(calls.filter((call) => call.includes('kaputt'))).toHaveLength(2); // 1 + 1 Wiederholung
    expect(state.log.find((entry) => entry.stepId === 'k')).toMatchObject({ status: 'failed', detail: 'HTTP 503 (nach 2 Versuchen)' });
    expect(calls.at(-1)).toBe('notify Ende: k=503');
  });

  it('KI-Entscheidung nur mit erlaubter Antwort; Zeitlimit greift', async () => {
    const def: WorkflowDef = { version: 1, trigger: { kind: 'manual' }, steps: [{ id: 'd', type: 'ai-decide', question: 'Dringend?', options: ['ja', 'nein'], saveAs: 'antwort' }] };
    const odd = host({ aiAnswer: 'vielleicht' } as never);
    expect((await runWorkflow(def, odd.h, newExecution('a', def, 't', false, odd.h.now()))).error).toContain('keine der erlaubten');
    const slow: WorkflowDef = { version: 1, trigger: { kind: 'manual' }, steps: [{ id: 's', type: 'http', method: 'GET', url: 'https://x.example', saveAs: 'r', timeoutSec: 1 }] };
    const late = host({ http: () => new Promise((resolve) => setTimeout(() => resolve({ status: 200, text: '' }), 2000)) });
    expect((await runWorkflow(slow, late.h, newExecution('a', slow, 't', false, late.h.now()))).error).toContain('Zeitlimit 1 s');
  });

  it('Validierung findet Fehler verständlich; alle Vorlagen sind gültig', () => {
    expect(validateWorkflow({ version: 1, trigger: { kind: 'manual' }, steps: [{ id: 'a', type: 'http', method: 'GET', url: 'http://unsicher', saveAs: 'x' }, { id: 'a', type: 'delay', minutes: 0 }] })).toEqual(['Ablauf Schritt 1: nur HTTPS-Adressen.', 'Ablauf Schritt 2: fehlende oder doppelte ID.', 'Ablauf Schritt 2: Verzögerung 1 min – 7 Tage.']);
    for (const template of WORKFLOW_TEMPLATES) expect(validateWorkflow(template.def), template.id).toEqual([]);
  });
});
