/**
 * Workflow-Engine für Automationen (deterministisch, ohne LLM – außer im ausdrücklichen KI-Entscheidungsschritt).
 * Läuft im Cloud-Worker (echte Ausführung) und im Browser (Probelauf ohne Nebenwirkungen). Der Zustand (Variablen,
 * Position, Wartegrund) wird nach jedem Schritt gespeichert; Verzögerungen und Freigaben pausieren und setzen am selben
 * Schritt fort.
 */
import type { Schedule } from './automation';

export type Trigger =
  | { kind: 'schedule'; schedule: Schedule }
  | { kind: 'manual' }
  | { kind: 'ha-state'; entity: string; to?: string | null; from?: string | null }
  | { kind: 'github'; event: 'pull_request' | 'issue'; repo: string };

export interface Condition { left: string; op: '==' | '!=' | '>' | '>=' | '<' | '<=' | 'contains' | 'empty' | 'not-empty'; right?: string }
export interface ConditionGroup { match: 'all' | 'any'; items: Condition[] }

interface StepBase { id: string; title?: string; retries?: number; timeoutSec?: number; onError?: 'stop' | 'continue' }
export type Step =
  | StepBase & { type: 'if'; when: ConditionGroup; then: Step[]; else: Step[] }
  | StepBase & { type: 'parallel'; branches: Step[][] }
  | StepBase & { type: 'loop'; over: string; as: string; steps: Step[] }
  | StepBase & { type: 'set'; name: string; value: string }
  | StepBase & { type: 'delay'; minutes: number }
  | StepBase & { type: 'until-time'; time: string; timeZone: string }
  | StepBase & { type: 'approval'; question: string }
  | StepBase & { type: 'notify'; title: string; body: string }
  | StepBase & { type: 'ha-get'; entity: string; saveAs: string }
  | StepBase & { type: 'ha-call'; domain: string; service: string; entity: string; data?: Record<string, string> }
  | StepBase & { type: 'http'; method: 'GET' | 'POST'; url: string; body?: string; saveAs: string }
  | StepBase & { type: 'ai-decide'; question: string; options: string[]; saveAs: string }
  | StepBase & { type: 'agent'; prompt: string; capabilities?: string[] }
  | StepBase & { type: 'subflow'; automationId: string }
  | StepBase & { type: 'stop'; reason: string };

export interface WorkflowDef { version: 1; trigger: Trigger; steps: Step[]; vars?: Record<string, string> }

export interface StepLog { at: string; stepId: string; title: string; status: 'ok' | 'skipped' | 'failed' | 'waiting' | 'simulated'; detail: string; ms: number }
export interface ExecutionState {
  id: string; automationId: string; startedAt: string; endedAt: string | null;
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'stopped';
  vars: Record<string, unknown>;
  /** Pfad zum nächsten Schritt, z. B. [2, 'then', 0] */
  cursor: Array<number | string>;
  waiting: { kind: 'delay' | 'approval'; until: string | null; question?: string; stepId: string } | null;
  log: StepLog[];
  error: string | null;
  dryRun: boolean;
  trigger: string;
}

export interface WorkflowHost {
  now(): Date;
  haGet(entity: string): Promise<{ state: string; attributes: Record<string, unknown> }>;
  haCall(domain: string, service: string, data: Record<string, unknown>): Promise<string>;
  http(method: 'GET' | 'POST', url: string, body?: string): Promise<{ status: number; text: string }>;
  notify(title: string, body: string): Promise<string>;
  aiDecide(question: string, options: string[], context: Record<string, unknown>): Promise<string>;
  startAgent(prompt: string, capabilities: string[]): Promise<string>;
  loadSubflow(id: string): Promise<WorkflowDef | null>;
  approved(stepId: string): boolean | null;
  save(state: ExecutionState): Promise<void>;
}

// ── Vorlagen-Text: {{name}} / {{name.attr}} ───────────────────────────────────────────────────────────────────────
export function lookup(vars: Record<string, unknown>, pathText: string): unknown {
  return pathText.trim().split('.').reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined), vars);
}
export function render(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_all, key: string) => { const value = lookup(vars, key); return value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value); });
}

// ── Bedingungen (ohne eval): Zahlen, Uhrzeiten „HH:MM“ und Text werden passend verglichen ──────────────────────
export function compare(left: string, op: Condition['op'], right = ''): boolean {
  if (op === 'empty') return left.trim() === '';
  if (op === 'not-empty') return left.trim() !== '';
  if (op === 'contains') return left.toLowerCase().includes(right.toLowerCase());
  const time = /^\d{1,2}:\d{2}$/;
  const asNum = (value: string) => (time.test(value) ? Number(value.split(':')[0]) * 60 + Number(value.split(':')[1]) : Number(value.replace(',', '.')));
  const numeric = left.trim() !== '' && right.trim() !== '' && Number.isFinite(asNum(left)) && Number.isFinite(asNum(right));
  const a: number | string = numeric ? asNum(left) : left.toLowerCase(); const b: number | string = numeric ? asNum(right) : right.toLowerCase();
  switch (op) {
    case '==': return a === b; case '!=': return a !== b;
    case '>': return a > b; case '>=': return a >= b; case '<': return a < b; case '<=': return a <= b;
  }
}
export function evaluate(group: ConditionGroup, vars: Record<string, unknown>): boolean {
  const results = group.items.map((item) => compare(render(item.left, vars), item.op, render(item.right ?? '', vars)));
  return group.match === 'all' ? results.every(Boolean) : results.some(Boolean);
}

// ── Validierung ──────────────────────────────────────────────────────────────────────────────────────────────────
export function validateWorkflow(def: WorkflowDef, depth = 0): string[] {
  const problems: string[] = []; const ids = new Set<string>();
  if (def.version !== 1) problems.push('Unbekannte Version.');
  const walk = (steps: Step[], where: string, level: number) => {
    if (level > 6) { problems.push(`${where}: zu tief verschachtelt (max. 6 Ebenen).`); return; }
    steps.forEach((step, index) => {
      const at = `${where} Schritt ${index + 1}`;
      if (!step.id || ids.has(step.id)) problems.push(`${at}: fehlende oder doppelte ID.`); else ids.add(step.id);
      if (step.retries != null && (step.retries < 0 || step.retries > 5)) problems.push(`${at}: Wiederholungen 0–5.`);
      if (step.timeoutSec != null && (step.timeoutSec < 1 || step.timeoutSec > 1800)) problems.push(`${at}: Zeitlimit 1–1800 s.`);
      switch (step.type) {
        case 'if': if (!step.when.items.length) problems.push(`${at}: Bedingung ohne Regeln.`); walk(step.then, `${at} (dann)`, level + 1); walk(step.else, `${at} (sonst)`, level + 1); break;
        case 'parallel': if (step.branches.length < 2 || step.branches.length > 5) problems.push(`${at}: 2–5 parallele Zweige.`); step.branches.forEach((branch, b) => walk(branch, `${at} (Zweig ${b + 1})`, level + 1)); break;
        case 'loop': if (!step.over || !step.as) problems.push(`${at}: Liste und Variablenname angeben.`); walk(step.steps, `${at} (Schleife)`, level + 1); break;
        case 'delay': if (!(step.minutes > 0 && step.minutes <= 7 * 24 * 60)) problems.push(`${at}: Verzögerung 1 min – 7 Tage.`); break;
        case 'until-time': if (!/^\d{1,2}:\d{2}$/.test(step.time)) problems.push(`${at}: Uhrzeit HH:MM.`); break;
        case 'ha-call': if (!/^[a-z_]+$/.test(step.domain) || !/^[a-z_]+$/.test(step.service)) problems.push(`${at}: Domäne/Dienst nur Kleinbuchstaben und _ (z. B. light.turn_on).`); break;
        case 'ha-get': if (!step.entity || !step.saveAs) problems.push(`${at}: Entität und Variablenname angeben.`); break;
        case 'http': if (!/^https:\/\//.test(step.url) && !/^\{\{/.test(step.url)) problems.push(`${at}: nur HTTPS-Adressen.`); break;
        case 'ai-decide': if (step.options.length < 2) problems.push(`${at}: mindestens zwei Antwortmöglichkeiten.`); break;
        case 'subflow': if (depth >= 3) problems.push(`${at}: Unter-Workflows max. 3 Ebenen.`); break;
        default: break;
      }
    });
  };
  walk(def.steps, 'Ablauf', 0);
  if (!def.steps.length) problems.push('Mindestens ein Schritt.');
  return problems;
}

// ── Ausführung ───────────────────────────────────────────────────────────────────────────────────────────────────
class Pause extends Error { constructor(public waiting: NonNullable<ExecutionState['waiting']>) { super('pause'); } }
class Stop extends Error {}
const SIDE_EFFECTS = new Set(['notify', 'ha-call', 'http', 'agent']);

function stepLabel(step: Step): string {
  if (step.title) return step.title;
  switch (step.type) {
    case 'if': return 'Wenn …'; case 'parallel': return 'Gleichzeitig'; case 'loop': return `Für jedes ${step.as}`; case 'set': return `${step.name} setzen`;
    case 'delay': return `${step.minutes} min warten`; case 'until-time': return `Warten bis ${step.time}`; case 'approval': return 'Freigabe einholen'; case 'notify': return 'Benachrichtigen';
    case 'ha-get': return `${step.entity} lesen`; case 'ha-call': return `${step.domain}.${step.service} → ${step.entity}`; case 'http': return `${step.method} ${step.url.slice(0, 40)}`;
    case 'ai-decide': return 'KI entscheidet'; case 'agent': return 'Agent beauftragen'; case 'subflow': return 'Unter-Workflow'; case 'stop': return 'Beenden';
  }
}

function withTimeout<T>(promise: Promise<T>, seconds: number | undefined): Promise<T> {
  if (!seconds) return promise;
  return Promise.race([promise, new Promise<T>((_resolve, reject) => setTimeout(() => reject(new Error(`Zeitlimit ${seconds} s überschritten`)), seconds * 1000))]);
}

/** Minuten bis zur nächsten Uhrzeit in einer Zeitzone. */
export function minutesUntil(time: string, timeZone: string, now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const current = (Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24) * 60 + Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const [h, m] = time.split(':').map(Number); const target = h * 60 + m;
  return target > current ? target - current : target + 24 * 60 - current;
}

export async function runWorkflow(def: WorkflowDef, host: WorkflowHost, state: ExecutionState, depth = 0): Promise<ExecutionState> {
  const started = Date.now();
  const log = (step: Step, status: StepLog['status'], detail: string, t0: number) => { state.log.push({ at: host.now().toISOString(), stepId: step.id, title: stepLabel(step), status, detail: detail.slice(0, 500), ms: Date.now() - t0 }); if (state.log.length > 300) state.log.splice(0, state.log.length - 300); };

  const execute = async (step: Step, vars: Record<string, unknown>): Promise<void> => {
    const t0 = Date.now();
    if (state.dryRun && SIDE_EFFECTS.has(step.type)) {
      const summary = step.type === 'notify' ? `${render(step.title, vars)} – ${render(step.body, vars)}` : step.type === 'ha-call' ? `${step.domain}.${step.service}(${render(step.entity, vars)})` : step.type === 'http' ? `${step.method} ${render(step.url, vars)}` : step.type === 'agent' ? render(step.prompt, vars).slice(0, 120) : stepLabel(step);
      log(step, 'simulated', `Probelauf – würde ausführen: ${summary}`, t0); return;
    }
    let attempt = 0;
    for (;;) {
      try {
        const detail = await withTimeout(runOne(step, vars), step.timeoutSec);
        if (detail !== null) log(step, 'ok', detail, t0);
        return;
      } catch (error) {
        if (error instanceof Pause || error instanceof Stop) throw error;
        attempt += 1;
        if (attempt <= (step.retries ?? 0)) { await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 500 * 2 ** attempt))); continue; }
        const message = error instanceof Error ? error.message : String(error);
        log(step, 'failed', `${message}${attempt > 1 ? ` (nach ${attempt} Versuchen)` : ''}`, t0);
        if (step.onError === 'continue') return;
        throw new Error(`${stepLabel(step)}: ${message}`);
      }
    }
  };

  const runOne = async (step: Step, vars: Record<string, unknown>): Promise<string | null> => {
    switch (step.type) {
      case 'set': vars[step.name] = render(step.value, vars); return `${step.name} = ${String(vars[step.name]).slice(0, 80)}`;
      case 'notify': return host.notify(render(step.title, vars), render(step.body, vars));
      case 'ha-get': { const entity = render(step.entity, vars); const value = await host.haGet(entity); vars[step.saveAs] = { state: value.state, ...value.attributes }; return `${entity} = ${value.state}`; }
      case 'ha-call': { const entity = render(step.entity, vars); const data = Object.fromEntries(Object.entries(step.data ?? {}).map(([key, value]) => [key, /^\d+(\.\d+)?$/.test(render(value, vars)) ? Number(render(value, vars)) : render(value, vars)])); return host.haCall(step.domain, step.service, { entity_id: entity, ...data }); }
      case 'http': { const response = await host.http(step.method, render(step.url, vars), step.body ? render(step.body, vars) : undefined); let parsed: unknown = response.text; try { parsed = JSON.parse(response.text); } catch { /* Text */ } vars[step.saveAs] = { status: response.status, body: parsed }; if (response.status >= 400) throw new Error(`HTTP ${response.status}`); return `HTTP ${response.status}`; }
      case 'ai-decide': {
        const answer = (await host.aiDecide(render(step.question, vars), step.options, vars)).trim();
        // Nur erlaubte Antworten gelten – sonst Fehler statt stiller Fehlentscheidung.
        const match = step.options.find((option) => option.toLowerCase() === answer.toLowerCase()) ?? step.options.find((option) => answer.toLowerCase().includes(option.toLowerCase()));
        if (!match) throw new Error(`KI-Antwort „${answer.slice(0, 60)}“ ist keine der erlaubten Möglichkeiten.`);
        vars[step.saveAs] = match; return `Entscheidung: ${match}`;
      }
      case 'agent': return host.startAgent(render(step.prompt, vars), step.capabilities ?? []);
      case 'stop': throw new Stop(render(step.reason, vars));
      case 'approval': {
        const decision = host.approved(step.id);
        if (decision === true) return 'Freigegeben';
        if (decision === false) throw new Stop('Freigabe abgelehnt');
        throw new Pause({ kind: 'approval', until: null, question: render(step.question, vars), stepId: step.id });
      }
      case 'delay': case 'until-time': {
        if (state.waiting?.stepId === step.id && state.waiting.until && Date.parse(state.waiting.until) <= host.now().getTime()) { state.waiting = null; return 'Wartezeit vorbei'; }
        const minutes = step.type === 'delay' ? step.minutes : minutesUntil(step.time, step.timeZone, host.now());
        throw new Pause({ kind: 'delay', until: new Date(host.now().getTime() + minutes * 60_000).toISOString(), stepId: step.id });
      }
      case 'subflow': {
        const sub = await host.loadSubflow(step.automationId);
        if (!sub) throw new Error('Unter-Workflow nicht gefunden.');
        if (depth >= 3) throw new Error('Zu viele verschachtelte Unter-Workflows.');
        const inner: ExecutionState = { ...state, cursor: [], log: [], waiting: null, status: 'running', vars: { ...vars } };
        const result = await runWorkflow(sub, host, inner, depth + 1);
        state.log.push(...result.log.map((entry) => ({ ...entry, title: `↳ ${entry.title}` })));
        if (result.status === 'failed') throw new Error(result.error ?? 'Unter-Workflow fehlgeschlagen');
        if (result.status === 'waiting') throw new Error('Unter-Workflows dürfen nicht pausieren (keine Verzögerung/Freigabe darin).');
        Object.assign(vars, result.vars); return `Unter-Workflow: ${result.log.length} Schritte`;
      }
      case 'if': case 'parallel': case 'loop': return null; // in walk behandelt
    }
  };

  /** Läuft Schritte ab `from` (Cursor-Pfad) – Cursor wird vor jedem Schritt gespeichert (Wiederaufnahme). */
  const walk = async (steps: Step[], prefix: Array<number | string>, vars: Record<string, unknown>, resume: Array<number | string>): Promise<void> => {
    const startAt = typeof resume[0] === 'number' ? resume[0] : 0;
    for (let index = startAt; index < steps.length; index += 1) {
      const step = steps[index];
      const rest = index === startAt ? resume.slice(1) : [];
      state.cursor = [...prefix, index];
      if (step.type === 'if') {
        const branch = rest[0] === 'then' || rest[0] === 'else' ? rest[0] : evaluate(step.when, vars) ? 'then' : 'else';
        if (!rest.length) log(step, 'ok', `Bedingung ${branch === 'then' ? 'erfüllt' : 'nicht erfüllt'}`, Date.now());
        await walk(branch === 'then' ? step.then : step.else, [...prefix, index, branch], vars, rest.slice(1));
      } else if (step.type === 'parallel') {
        const t0 = Date.now();
        // Parallel nur für Schritte ohne Pause (Verzögerung/Freigabe in Zweigen wird abgelehnt).
        const results = await Promise.allSettled(step.branches.map((branch, b) => walk(branch, [...prefix, index, 'b', b], vars, [])));
        const failed = results.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
        if (failed.some((result) => result.reason instanceof Pause)) throw new Error('Verzögerungen und Freigaben sind in parallelen Zweigen nicht erlaubt.');
        if (failed.length) { log(step, 'failed', failed.map((result) => String(result.reason?.message ?? result.reason)).join(' · '), t0); if (step.onError !== 'continue') throw failed[0].reason; }
        else log(step, 'ok', `${step.branches.length} Zweige fertig`, t0);
      } else if (step.type === 'loop') {
        const list = lookup(vars, step.over);
        const items = Array.isArray(list) ? list.slice(0, 50) : typeof list === 'string' ? list.split(/[,\n]/).map((item) => item.trim()).filter(Boolean).slice(0, 50) : [];
        const startItem = typeof rest[0] === 'number' ? rest[0] : 0;
        for (let i = startItem; i < items.length; i += 1) { vars[step.as] = items[i]; await walk(step.steps, [...prefix, index, i], vars, i === startItem ? rest.slice(1) : []); }
        log(step, 'ok', `${items.length} Durchläufe`, Date.now());
      } else {
        await execute(step, vars);
      }
    }
  };

  state.status = 'running';
  try {
    await walk(def.steps, [], state.vars, state.cursor);
    state.status = 'completed'; state.endedAt = host.now().toISOString(); state.cursor = []; state.waiting = null;
  } catch (error) {
    if (error instanceof Pause) {
      state.status = 'waiting'; state.waiting = error.waiting;
      state.log.push({ at: host.now().toISOString(), stepId: error.waiting.stepId, title: error.waiting.kind === 'approval' ? 'Freigabe einholen' : 'Warten', status: 'waiting', detail: error.waiting.kind === 'approval' ? error.waiting.question ?? '' : `bis ${error.waiting.until}`, ms: Date.now() - started });
    } else if (error instanceof Stop) {
      state.status = 'stopped'; state.endedAt = host.now().toISOString(); state.error = error.message || null;
    } else {
      state.status = 'failed'; state.endedAt = host.now().toISOString(); state.error = error instanceof Error ? error.message : String(error);
    }
  }
  await host.save(state);
  return state;
}

export function newExecution(automationId: string, def: WorkflowDef, trigger: string, dryRun: boolean, now: Date, extraVars: Record<string, unknown> = {}): ExecutionState {
  return { id: `exec_${now.getTime().toString(36)}`, automationId, startedAt: now.toISOString(), endedAt: null, status: 'running', vars: { ...(def.vars ?? {}), jetzt: now.toISOString(), uhrzeit: now.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }), ...extraVars }, cursor: [], waiting: null, log: [], error: null, dryRun, trigger };
}
