/** Workflow-Automationen: Vorlagen, Editor (wie Kurzbefehle), Probelauf im Browser, Verlauf, Freigaben, Ausführen. */
import { useState } from 'preact/hooks';
import { nextOccurrence, type Schedule } from '../../core/automation';
import { newExecution, runWorkflow, validateWorkflow, type Condition, type ExecutionState, type Step, type Trigger, type WorkflowDef, type WorkflowHost } from '../../core/workflow';
import { WORKFLOW_TEMPLATES } from '../../core/workflowTemplates';
import { errorMessage, makeId } from '../../core/util';
import { relTime } from '../hooks';
import { dispatchWorker } from '../services/runs';
import { db, effectiveSettings, toast } from '../state';
import { Icon } from '../ui/icons';
import { Button, Card, Field, Pill, Sheet, Toggle, useConfirm } from '../ui/primitives';

export interface WorkflowDoc {
  id: string; title: string; prompt: string; modes: never[]; projectId: string | null; schedule: Schedule; enabled: boolean; nextRunAt: string | null; lastRunAt: string | null; lastRunId: string | null; createdAt: string; updatedAt: string;
  workflow: WorkflowDef; execution?: ExecutionState | null; approvals?: Record<string, boolean>; runRequestedAt?: string | null; lastError?: string | null;
  history?: Array<Pick<ExecutionState, 'id' | 'startedAt' | 'endedAt' | 'status' | 'error' | 'trigger' | 'dryRun'> & { steps: ExecutionState['log'] }>;
}

const zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin'; } catch { return 'Europe/Berlin'; } })();
const STEP_TYPES: Array<{ group: string; items: Array<[Step['type'], string]> }> = [
  { group: 'Steuerung', items: [['if', 'Wenn … dann … sonst'], ['parallel', 'Gleichzeitig'], ['loop', 'Für jedes Element'], ['delay', 'Warten (Minuten)'], ['until-time', 'Warten bis Uhrzeit'], ['approval', 'Freigabe einholen'], ['stop', 'Beenden']] },
  { group: 'Smart Home', items: [['ha-get', 'Zustand lesen (Home Assistant)'], ['ha-call', 'Gerät steuern (Home Assistant)']] },
  { group: 'Aktionen', items: [['notify', 'Benachrichtigen'], ['agent', 'Agent beauftragen'], ['http', 'Webanfrage (HTTPS)'], ['ai-decide', 'KI entscheidet'], ['set', 'Variable setzen'], ['subflow', 'Unter-Workflow']] },
];
const ICON: Record<Step['type'], string> = { if: 'sort', parallel: 'layers', loop: 'repeat', delay: 'clock', 'until-time': 'clock', approval: 'shield', stop: 'stop', 'ha-get': 'monitor', 'ha-call': 'bolt', notify: 'bell', agent: 'agent', http: 'globe', 'ai-decide': 'brain', set: 'pen', subflow: 'blocks' };

function blank(type: Step['type']): Step {
  const id = makeId('s').slice(-8);
  switch (type) {
    case 'if': return { id, type, when: { match: 'all', items: [{ left: '{{uhrzeit}}', op: '>=', right: '22:00' }] }, then: [], else: [] };
    case 'parallel': return { id, type, branches: [[], []] };
    case 'loop': return { id, type, over: 'liste', as: 'eintrag', steps: [] };
    case 'delay': return { id, type, minutes: 10 };
    case 'until-time': return { id, type, time: '07:00', timeZone: zone };
    case 'approval': return { id, type, question: 'Soll ich fortfahren?' };
    case 'stop': return { id, type, reason: 'Nichts zu tun' };
    case 'ha-get': return { id, type, entity: 'light.wohnzimmer', saveAs: 'lampe' };
    case 'ha-call': return { id, type, domain: 'light', service: 'turn_on', entity: 'light.wohnzimmer', data: {} };
    case 'notify': return { id, type, title: 'Agentix', body: 'Fertig um {{uhrzeit}}' };
    case 'agent': return { id, type, prompt: 'Fasse … zusammen.' };
    case 'http': return { id, type, method: 'GET', url: 'https://example.com', saveAs: 'antwort' };
    case 'ai-decide': return { id, type, question: 'Ist das dringend?', options: ['ja', 'nein'], saveAs: 'entscheidung' };
    case 'set': return { id, type, name: 'wert', value: '' };
    case 'subflow': return { id, type, automationId: '' };
  }
}

const input = (value: string, onInput: (value: string) => void, extra: Record<string, unknown> = {}) => <input value={value} onInput={(event) => onInput((event.target as HTMLInputElement).value)} {...extra} />;

function ConditionEditor({ value, onChange }: { value: Extract<Step, { type: 'if' }>['when']; onChange: (next: Extract<Step, { type: 'if' }>['when']) => void }) {
  const set = (index: number, patch: Partial<Condition>) => onChange({ ...value, items: value.items.map((item, i) => (i === index ? { ...item, ...patch } : item)) });
  return (
    <div class="wf-cond">
      <select value={value.match} onChange={(event) => onChange({ ...value, match: (event.target as HTMLSelectElement).value as 'all' | 'any' })} aria-label="Verknüpfung"><option value="all">alle Regeln</option><option value="any">mindestens eine</option></select>
      {value.items.map((item, index) => (
        <div class="wf-cond-row" key={index}>
          {input(item.left, (left) => set(index, { left }), { 'aria-label': 'Wert', placeholder: '{{lampe.state}}' })}
          <select value={item.op} onChange={(event) => set(index, { op: (event.target as HTMLSelectElement).value as Condition['op'] })} aria-label="Vergleich">{(['==', '!=', '>', '>=', '<', '<=', 'contains', 'empty', 'not-empty'] as const).map((op) => <option key={op} value={op}>{({ '==': 'ist', '!=': 'ist nicht', '>': '>', '>=': '≥', '<': '<', '<=': '≤', contains: 'enthält', empty: 'ist leer', 'not-empty': 'ist nicht leer' })[op]}</option>)}</select>
          {item.op === 'empty' || item.op === 'not-empty' ? null : input(item.right ?? '', (right) => set(index, { right }), { 'aria-label': 'Vergleichswert', placeholder: 'off' })}
          <button type="button" class="icon-btn" aria-label="Regel entfernen" onClick={() => onChange({ ...value, items: value.items.filter((_item, i) => i !== index) })}><Icon name="close" size={13} /></button>
        </div>
      ))}
      <button type="button" class="link small" onClick={() => onChange({ ...value, items: [...value.items, { left: '', op: '==', right: '' }] })}>+ Regel</button>
    </div>
  );
}

function StepFields({ step, onChange }: { step: Step; onChange: (next: Step) => void }) {
  const set = (patch: Partial<Step>) => onChange({ ...step, ...patch } as Step);
  switch (step.type) {
    case 'if': return <ConditionEditor value={step.when} onChange={(when) => set({ when })} />;
    case 'loop': return <div class="wf-fields"><Field label="Liste (Variable)">{input(step.over, (over) => set({ over }))}</Field><Field label="Element heißt">{input(step.as, (as) => set({ as }))}</Field></div>;
    case 'delay': return <Field label="Minuten"><input type="number" min={1} max={10080} value={step.minutes} onInput={(event) => set({ minutes: Number((event.target as HTMLInputElement).value) })} /></Field>;
    case 'until-time': return <Field label={`Uhrzeit (${step.timeZone})`}><input type="time" value={step.time} onInput={(event) => set({ time: (event.target as HTMLInputElement).value })} /></Field>;
    case 'approval': return <Field label="Frage">{input(step.question, (question) => set({ question }))}</Field>;
    case 'stop': return <Field label="Grund">{input(step.reason, (reason) => set({ reason }))}</Field>;
    case 'ha-get': return <div class="wf-fields"><Field label="Entität">{input(step.entity, (entity) => set({ entity }), { placeholder: 'sensor.temperatur' })}</Field><Field label="Speichern als">{input(step.saveAs, (saveAs) => set({ saveAs }))}</Field></div>;
    case 'ha-call': return <div class="wf-fields"><Field label="Dienst">{input(`${step.domain}.${step.service}`, (value) => { const [domain, service = ''] = value.split('.'); set({ domain, service }); }, { placeholder: 'light.turn_on' })}</Field><Field label="Entität">{input(step.entity, (entity) => set({ entity }))}</Field><Field label="Daten (name=wert, …)">{input(Object.entries(step.data ?? {}).map(([k, v]) => `${k}=${v}`).join(', '), (text) => set({ data: Object.fromEntries(text.split(',').map((part) => part.split('=').map((piece) => piece.trim())).filter(([k]) => k)) }), { placeholder: 'brightness_pct=40' })}</Field></div>;
    case 'notify': return <div class="wf-fields"><Field label="Titel">{input(step.title, (title) => set({ title }))}</Field><Field label="Text">{input(step.body, (body) => set({ body }))}</Field></div>;
    case 'agent': return <Field label="Auftrag"><textarea rows={3} value={step.prompt} onInput={(event) => set({ prompt: (event.target as HTMLTextAreaElement).value })} /></Field>;
    case 'http': return <div class="wf-fields"><Field label="Methode"><select value={step.method} onChange={(event) => set({ method: (event.target as HTMLSelectElement).value as 'GET' | 'POST' })}><option>GET</option><option>POST</option></select></Field><Field label="Adresse (HTTPS)">{input(step.url, (url) => set({ url }))}</Field><Field label="Speichern als">{input(step.saveAs, (saveAs) => set({ saveAs }))}</Field></div>;
    case 'ai-decide': return <div class="wf-fields"><Field label="Frage">{input(step.question, (question) => set({ question }))}</Field><Field label="Möglichkeiten (Komma)">{input(step.options.join(', '), (text) => set({ options: text.split(',').map((item) => item.trim()).filter(Boolean) }))}</Field><Field label="Speichern als">{input(step.saveAs, (saveAs) => set({ saveAs }))}</Field></div>;
    case 'set': return <div class="wf-fields"><Field label="Name">{input(step.name, (name) => set({ name }))}</Field><Field label="Wert">{input(step.value, (value) => set({ value }))}</Field></div>;
    case 'subflow': return <Field label="Automation-ID">{input(step.automationId, (automationId) => set({ automationId }))}</Field>;
    case 'parallel': return null;
  }
}

function StepList({ steps, onChange, depth = 0 }: { steps: Step[]; onChange: (next: Step[]) => void; depth?: number }) {
  const update = (index: number, next: Step) => onChange(steps.map((step, i) => (i === index ? next : step)));
  const move = (index: number, delta: number) => { const next = [...steps]; const [item] = next.splice(index, 1); next.splice(index + delta, 0, item); onChange(next); };
  return (
    <div class={`wf-steps depth-${depth}`}>
      {steps.map((step, index) => (
        <div class={`wf-step type-${step.type}`} key={step.id}>
          <div class="wf-step-head">
            <Icon name={ICON[step.type]} size={15} />
            <input class="wf-step-title" value={step.title ?? ''} placeholder={STEP_TYPES.flatMap((group) => group.items).find(([type]) => type === step.type)?.[1]} aria-label="Schrittname" onInput={(event) => update(index, { ...step, title: (event.target as HTMLInputElement).value || undefined } as Step)} />
            <button type="button" class="icon-btn" aria-label="Nach oben" disabled={index === 0} onClick={() => move(index, -1)}><Icon name="up" size={13} /></button>
            <button type="button" class="icon-btn" aria-label="Nach unten" disabled={index === steps.length - 1} onClick={() => move(index, 1)}><Icon name="down" size={13} /></button>
            <button type="button" class="icon-btn" aria-label="Schritt entfernen" onClick={() => onChange(steps.filter((_item, i) => i !== index))}><Icon name="trash" size={13} /></button>
          </div>
          <StepFields step={step} onChange={(next) => update(index, next)} />
          {step.type === 'if' ? <><div class="wf-branch-label">dann</div><StepList steps={step.then} depth={depth + 1} onChange={(then) => update(index, { ...step, then })} /><div class="wf-branch-label">sonst</div><StepList steps={step.else} depth={depth + 1} onChange={(otherwise) => update(index, { ...step, else: otherwise })} /></> : null}
          {step.type === 'loop' ? <StepList steps={step.steps} depth={depth + 1} onChange={(inner) => update(index, { ...step, steps: inner })} /> : null}
          {step.type === 'parallel' ? step.branches.map((branch, b) => <div key={b}><div class="wf-branch-label">Zweig {b + 1}</div><StepList steps={branch} depth={depth + 1} onChange={(inner) => update(index, { ...step, branches: step.branches.map((item, i) => (i === b ? inner : item)) })} /></div>) : null}
          {step.type !== 'if' && step.type !== 'parallel' && step.type !== 'loop' && depth < 6 ? (
            <details class="wf-adv"><summary>Fehlerbehandlung</summary><div class="wf-fields">
              <Field label="Wiederholungen"><input type="number" min={0} max={5} value={step.retries ?? 0} onInput={(event) => update(index, { ...step, retries: Number((event.target as HTMLInputElement).value) } as Step)} /></Field>
              <Field label="Zeitlimit (s)"><input type="number" min={1} max={1800} value={step.timeoutSec ?? ''} onInput={(event) => update(index, { ...step, timeoutSec: Number((event.target as HTMLInputElement).value) || undefined } as Step)} /></Field>
              <Field label="Bei Fehler"><select value={step.onError ?? 'stop'} onChange={(event) => update(index, { ...step, onError: (event.target as HTMLSelectElement).value as 'stop' | 'continue' } as Step)}><option value="stop">abbrechen</option><option value="continue">weitermachen</option></select></Field>
            </div></details>
          ) : null}
        </div>
      ))}
      {depth < 6 ? <select class="wf-add" value="" aria-label="Schritt hinzufügen" onChange={(event) => { const type = (event.target as HTMLSelectElement).value as Step['type']; if (type) onChange([...steps, blank(type)]); (event.target as HTMLSelectElement).value = ''; }}>
        <option value="">+ Schritt hinzufügen…</option>
        {STEP_TYPES.map((group) => <optgroup key={group.group} label={group.group}>{group.items.map(([type, label]) => <option key={type} value={type}>{label}</option>)}</optgroup>)}
      </select> : null}
    </div>
  );
}

function TriggerEditor({ trigger, onChange }: { trigger: Trigger; onChange: (next: Trigger) => void }) {
  return (
    <div class="wf-trigger">
      <Field label="Auslöser"><select value={trigger.kind} onChange={(event) => { const kind = (event.target as HTMLSelectElement).value; onChange(kind === 'schedule' ? { kind, schedule: { kind: 'daily', time: '07:30', timeZone: zone } } : kind === 'ha-state' ? { kind, entity: 'person.ich', to: 'home' } : kind === 'github' ? { kind, event: 'pull_request', repo: effectiveSettings.value.github ? `${effectiveSettings.value.github.owner}/${effectiveSettings.value.github.repo}` : 'owner/repo' } : { kind: 'manual' }); }}>
        <option value="schedule">Zeitplan</option><option value="manual">Nur manuell</option><option value="ha-state">Home-Assistant-Zustand ändert sich</option><option value="github">Neuer Pull Request / neues Issue</option>
      </select></Field>
      {trigger.kind === 'schedule' ? (
        <div class="wf-fields">
          <Field label="Rhythmus"><select value={trigger.schedule.kind} onChange={(event) => { const kind = (event.target as HTMLSelectElement).value; onChange({ kind: 'schedule', schedule: kind === 'interval' ? { kind: 'interval', hours: 1 } : kind === 'weekly' ? { kind: 'weekly', weekday: 1, time: '07:30', timeZone: zone } : { kind: 'daily', time: '07:30', timeZone: zone } }); }}><option value="daily">täglich</option><option value="weekly">wöchentlich</option><option value="interval">alle x Stunden</option></select></Field>
          {trigger.schedule.kind === 'interval' ? <Field label="Stunden"><input type="number" min={1} max={168} value={trigger.schedule.hours} onInput={(event) => onChange({ kind: 'schedule', schedule: { kind: 'interval', hours: Number((event.target as HTMLInputElement).value) || 1 } })} /></Field> : <Field label="Uhrzeit"><input type="time" value={trigger.schedule.time} onInput={(event) => onChange({ kind: 'schedule', schedule: { ...(trigger.schedule as Extract<Schedule, { time: string }>), time: (event.target as HTMLInputElement).value } })} /></Field>}
          {trigger.schedule.kind === 'weekly' ? <Field label="Wochentag"><select value={trigger.schedule.weekday} onChange={(event) => onChange({ kind: 'schedule', schedule: { ...(trigger.schedule as Extract<Schedule, { kind: 'weekly' }>), weekday: Number((event.target as HTMLSelectElement).value) } })}>{['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'].map((day, i) => <option key={day} value={i}>{day}</option>)}</select></Field> : null}
        </div>
      ) : null}
      {trigger.kind === 'ha-state' ? <div class="wf-fields"><Field label="Entität">{input(trigger.entity, (entity) => onChange({ ...trigger, entity }))}</Field><Field label="Wechsel zu (optional)">{input(trigger.to ?? '', (to) => onChange({ ...trigger, to: to || null }), { placeholder: 'home' })}</Field></div> : null}
      {trigger.kind === 'github' ? <div class="wf-fields"><Field label="Ereignis"><select value={trigger.event} onChange={(event) => onChange({ ...trigger, event: (event.target as HTMLSelectElement).value as 'pull_request' | 'issue' })}><option value="pull_request">Pull Request</option><option value="issue">Issue</option></select></Field><Field label="Repository">{input(trigger.repo, (repo) => onChange({ ...trigger, repo }))}</Field></div> : null}
      {trigger.kind === 'ha-state' || trigger.kind === 'github' ? <p class="muted small">Ohne eigenen Server prüft der Cloud-Worker das Ereignis bei jedem Lauf des Zeitplan-Wächters (Abstand siehe oben) – nicht sekundengenau.</p> : null}
    </div>
  );
}

/** Probelauf im Browser: liest nichts aus Home Assistant/Web (CORS, Schlüssel bleiben im Worker), führt keine Aktionen aus. */
function browserHost(onSave: (state: ExecutionState) => void): WorkflowHost {
  return {
    now: () => new Date(),
    haGet: async (entity) => ({ state: 'unbekannt', attributes: { hinweis: `${entity} wird im Probelauf nicht gelesen` } }),
    haCall: async () => 'simuliert', http: async () => ({ status: 200, text: '{}' }), notify: async () => 'simuliert',
    aiDecide: async (_question, options) => options[0], startAgent: async () => 'simuliert', loadSubflow: async () => null,
    approved: () => true, save: async (state) => onSave(state),
  };
}

export function WorkflowEditor({ value, onClose }: { value: WorkflowDoc; onClose: () => void }) {
  const [doc, setDoc] = useState(value);
  const [json, setJson] = useState<string | null>(null);
  const [trial, setTrial] = useState<ExecutionState | null>(null);
  const problems = validateWorkflow(doc.workflow);
  const setDef = (patch: Partial<WorkflowDef>) => setDoc({ ...doc, workflow: { ...doc.workflow, ...patch } });
  const save = async () => {
    if (!doc.title.trim()) { toast('Bitte einen Namen eingeben.', 'error'); return; }
    if (problems.length) { toast(`Noch nicht gültig: ${problems[0]}`, 'error'); return; }
    const trigger = doc.workflow.trigger;
    const schedule: Schedule = trigger.kind === 'schedule' ? trigger.schedule : { kind: 'interval', hours: 1 };
    const next: WorkflowDoc = { ...doc, schedule, nextRunAt: trigger.kind === 'schedule' ? nextOccurrence(schedule, new Date()).toISOString() : null, updatedAt: new Date().toISOString() };
    await db.value!.set(`automations/${doc.id}`, JSON.parse(JSON.stringify(next)) as Record<string, unknown>);
    toast('Automation gespeichert.', 'success'); onClose();
  };
  return (
    <Sheet open title={value.title ? `Automation: ${value.title}` : 'Neue Automation'} onClose={onClose} wide>
      <div class="stack wf-editor">
        <Field label="Name">{input(doc.title, (title) => setDoc({ ...doc, title }))}</Field>
        <TriggerEditor trigger={doc.workflow.trigger} onChange={(trigger) => setDef({ trigger })} />
        <div class="row-between"><h3 class="notify-h">Ablauf</h3><button type="button" class="link small" onClick={() => setJson(json == null ? JSON.stringify(doc.workflow, null, 2) : null)}>{json == null ? 'Expertenmodus (JSON)' : 'Zurück zum Editor'}</button></div>
        {json != null ? (
          <><textarea class="wf-json" rows={16} value={json} spellcheck={false} aria-label="Workflow als JSON" onInput={(event) => setJson((event.target as HTMLTextAreaElement).value)} />
            <Button size="sm" onClick={() => { try { const parsed = JSON.parse(json) as WorkflowDef; const issues = validateWorkflow(parsed); if (issues.length) { toast(`JSON ungültig: ${issues[0]}`, 'error'); return; } setDoc({ ...doc, workflow: parsed }); setJson(null); } catch (error) { toast(`JSON-Fehler: ${errorMessage(error)}`, 'error'); } }}>Übernehmen</Button></>
        ) : <StepList steps={doc.workflow.steps} onChange={(steps) => setDef({ steps })} />}
        <p class="muted small">Variablen: <code>{'{{uhrzeit}}'}</code>, <code>{'{{jetzt}}'}</code>, gespeicherte Werte wie <code>{'{{lampe.state}}'}</code>, beim Ereignis <code>{'{{ereignis.…}}'}</code>.</p>
        {problems.length ? <div class="run-note small"><Icon name="alert" size={13} /> {problems.slice(0, 3).join(' · ')}</div> : null}
        {trial ? <ExecutionLog state={trial} /> : null}
        <div class="sheet-actions"><Button variant="ghost" icon="play" disabled={problems.length > 0} onClick={() => void runWorkflow(doc.workflow, browserHost(setTrial), newExecution(doc.id, doc.workflow, 'Probelauf', true, new Date())).then(setTrial)}>Probelauf</Button><Button variant="primary" onClick={() => void save()}>Speichern</Button></div>
      </div>
    </Sheet>
  );
}

function ExecutionLog({ state }: { state: Pick<ExecutionState, 'status' | 'error' | 'dryRun'> & { log?: ExecutionState['log']; steps?: ExecutionState['log'] } }) {
  const entries = state.log ?? state.steps ?? [];
  return (
    <div class="wf-log">
      <div class="wf-log-head"><Pill tone={state.status === 'completed' ? 'green' : state.status === 'failed' ? 'red' : state.status === 'waiting' ? 'amber' : 'neutral'} dot>{({ completed: 'fertig', failed: 'fehlgeschlagen', waiting: 'wartet', stopped: 'beendet', running: 'läuft' } as const)[state.status]}</Pill>{state.dryRun ? <Pill>Probelauf – keine Aktionen ausgeführt</Pill> : null}</div>
      <ol>{entries.map((entry, index) => <li key={index} class={`st-${entry.status}`}><strong>{entry.title}</strong><span>{entry.detail}</span><small>{entry.ms} ms</small></li>)}</ol>
      {state.error ? <p class="run-note error small">{state.error}</p> : null}
    </div>
  );
}

export function newWorkflowDoc(def?: WorkflowDef, title = ''): WorkflowDoc {
  const now = new Date().toISOString();
  return { id: makeId('auto'), title, prompt: '', modes: [], projectId: null, schedule: { kind: 'interval', hours: 1 }, enabled: true, nextRunAt: null, lastRunAt: null, lastRunId: null, createdAt: now, updatedAt: now, workflow: def ?? { version: 1, trigger: { kind: 'manual' }, steps: [] } };
}

export function TemplateGallery({ onPick }: { onPick: (doc: WorkflowDoc) => void }) {
  return (
    <div class="wf-templates">
      <button type="button" class="wf-template" onClick={() => onPick(newWorkflowDoc())}><Icon name="plus" size={16} /><strong>Leer beginnen</strong><small>Eigene Schritte zusammenstellen</small></button>
      {WORKFLOW_TEMPLATES.map((template) => (
        <button type="button" class="wf-template" key={template.id} onClick={() => onPick(newWorkflowDoc(JSON.parse(JSON.stringify(template.def)) as WorkflowDef, template.title))}>
          <small class="muted">{template.category}</small><strong>{template.title}</strong><small>{template.description}</small>{template.needs.length ? <small class="muted">Braucht: {template.needs.join(', ')}</small> : null}
        </button>
      ))}
    </div>
  );
}

export function WorkflowCard({ doc, onEdit }: { doc: WorkflowDoc; onEdit: () => void }) {
  const { ask, dialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const waiting = doc.execution?.status === 'waiting' ? doc.execution : null;
  const last = doc.history?.[0] ?? null;
  const trigger = doc.workflow.trigger;
  const runNow = async () => {
    await db.value!.update(`automations/${doc.id}`, { runRequestedAt: new Date().toISOString() });
    const result = await dispatchWorker(null).catch((error) => ({ ok: false, reason: errorMessage(error) }));
    toast(result.ok ? 'Wird ausgeführt – der Cloud-Worker startet (meist 30–60 s).' : `Vorgemerkt; Worker-Start fehlgeschlagen: ${'reason' in result ? result.reason : ''}`, result.ok ? 'success' : 'error');
  };
  return (
    <Card title={doc.title} actions={<div class="row-gap"><Toggle checked={doc.enabled} label="" onChange={(value) => void db.value!.update(`automations/${doc.id}`, { enabled: value })} /><Button size="sm" variant="ghost" onClick={onEdit}>Bearbeiten</Button></div>}>
      {dialog}
      <div class="tag-row">
        <Pill><Icon name={trigger.kind === 'schedule' ? 'clock' : trigger.kind === 'ha-state' ? 'monitor' : trigger.kind === 'github' ? 'git' : 'play'} size={11} /> {trigger.kind === 'schedule' ? (trigger.schedule.kind === 'interval' ? `alle ${trigger.schedule.hours} h` : `${trigger.schedule.kind === 'weekly' ? ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][trigger.schedule.weekday] + ' ' : 'täglich '}${trigger.schedule.time}`) : trigger.kind === 'ha-state' ? `${trigger.entity}${trigger.to ? ` → ${trigger.to}` : ''}` : trigger.kind === 'github' ? `${trigger.event === 'pull_request' ? 'PR' : 'Issue'} in ${trigger.repo}` : 'manuell'}</Pill>
        <Pill>{doc.workflow.steps.length} Schritte</Pill>
        {doc.nextRunAt && doc.enabled ? <Pill tone="blue">nächster Lauf {relTime(doc.nextRunAt)}</Pill> : null}
        {!doc.enabled ? <Pill>pausiert</Pill> : null}
        {doc.runRequestedAt ? <Pill tone="amber">Ausführung angefordert</Pill> : null}
      </div>
      {waiting?.waiting?.kind === 'approval' ? (
        <div class="run-note wf-approval"><Icon name="shield" size={14} /> <span>{waiting.waiting.question}</span>
          <Button size="sm" variant="primary" onClick={() => void db.value!.update(`automations/${doc.id}`, { [`approvals.${waiting.waiting!.stepId}`]: true }).then(() => dispatchWorker(null))}>Freigeben</Button>
          <Button size="sm" variant="ghost" onClick={() => void db.value!.update(`automations/${doc.id}`, { [`approvals.${waiting.waiting!.stepId}`]: false }).then(() => dispatchWorker(null))}>Ablehnen</Button></div>
      ) : waiting?.waiting?.kind === 'delay' ? <p class="muted small">Wartet bis {waiting.waiting.until ? new Date(waiting.waiting.until).toLocaleString('de-DE') : '?'}</p> : null}
      {last ? <p class="small">Zuletzt {relTime(last.startedAt)}: <strong>{({ completed: 'erfolgreich', failed: 'fehlgeschlagen', waiting: 'wartet', stopped: 'beendet', running: 'läuft' } as const)[last.status]}</strong>{last.error ? ` – ${last.error}` : ''} · {last.trigger}</p> : <p class="muted small">Noch nicht ausgeführt.</p>}
      {doc.lastError ? <p class="run-note error small">{doc.lastError}</p> : null}
      <div class="row-gap">
        <Button size="sm" icon="play" onClick={() => void runNow()}>Jetzt ausführen</Button>
        {doc.history?.length ? <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>{open ? 'Verlauf ausblenden' : `Verlauf (${doc.history.length})`}</Button> : null}
        <Button size="sm" variant="ghost" icon="trash" onClick={async () => { if (await ask('Automation löschen?', `„${doc.title}“ und ihr Verlauf werden gelöscht. Bereits gestartete Agentenaufträge bleiben erhalten.`, 'Löschen', true)) await db.value!.delete(`automations/${doc.id}`); }}>Löschen</Button>
      </div>
      {open ? doc.history!.map((entry) => <details key={entry.id} class="wf-hist"><summary>{new Date(entry.startedAt).toLocaleString('de-DE')} · {entry.status} · {entry.trigger}</summary><ExecutionLog state={entry} /></details>) : null}
    </Card>
  );
}
