import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { checkModeSupport, MODES } from '../../core/modes';
import { addCapability, capabilitiesFromModes, capabilityById, capabilityMissing, extractMentions, keepModel, mentionAt, planExecution, type CapabilityDefinition } from '../../core/capabilities';
import { readAttachment, type Attachment } from '../services/chatTools';
import { CapabilityChips, CapabilityList, capabilityEnv, MentionMenu, mentionCount, mentionPick, useCapabilityList } from './composerCaps';
import type { ResourceSnapshot } from '../../core/resources/model';
import { describeAvailability, freeShare } from '../../core/resources/availability';
import { AvailabilityView } from '../ui/availability';
import { HealthBook } from '../../core/providers/health';
import { workerSnapshots } from '../../core/resources/worker';
import { TOOL_SPECS } from '../../core/tools/spec';
import type { Chat, ChatMessage, ModelPolicy, RepoChoice, Run, WorkflowTemplate } from '../../core/types';
import { errorMessage, formatDuration, formatNumber, makeId } from '../../core/util';
import { navigate, relTime, useMedia, useNow, useQuery } from '../hooks';
import { repoIntent } from '../services/repos';
import { RepoPicker } from './repoPicker';
import { chatModelOptions, chatModelOptionsChecked, chooseChatModel, sendDirectMessage, type ChatAvailability, type StreamState } from '../services/chat';
import { startAgentRun } from '../services/runs';
import { chats, cloud, composerPreset, db, memory, effectiveSettings, models, projects, providerHealth, resources, runs, saveSettings, secrets, toast, usage, workers } from '../state';
import { Icon } from '../ui/icons';
import { TypedMarkdown } from '../ui/typewriter';
import { Thinker, useElapsed } from '../ui/thinker';
import { useDictation } from '../services/speech';
import { copyText } from '../ui/markdown';
import { Button, IconButton, QualityBadge, Sheet, Toggle } from '../ui/primitives';
import { LiveDeck, RunCard, WorkspacePanel, type WorkspaceTab } from './run';

function TemplateRow({ onUse }: { onUse: (template: WorkflowTemplate) => void }) {
  const templates = effectiveSettings.value.templates ?? [];
  if (!templates.length) return null;
  return (
    <div class="templates">
      <div class="side-title">Deine Vorlagen</div>
      <div class="template-row">{templates.map((template) => (
        <div class="template-chip" key={template.id}>
          <button type="button" class="template-use" onClick={() => onUse(template)}><Icon name={template.agent ? 'agent' : 'chat'} size={15} /><span class="clamp1">{template.title}</span></button>
          <button type="button" class="template-del" aria-label={`Vorlage ${template.title} löschen`} onClick={() => void saveSettings({ templates: templates.filter((item) => item.id !== template.id) })}><Icon name="close" size={12} /></button>
        </div>
      ))}</div>
    </div>
  );
}

const SUGGESTIONS = [
  { icon: 'code', title: 'Web-App bauen', text: 'Baue eine kleine, responsive Web-App für eine Einkaufsliste mit lokaler Speicherung und zeig mir Screenshots auf iPhone und Desktop.', caps: ['coding'] },
  { icon: 'bug', title: 'Repository verbessern', text: 'Analysiere mein Repository, finde die drei wichtigsten Schwachstellen und behebe sie mit Tests.', caps: ['coding'] },
  { icon: 'search', title: 'Tiefenrecherche', text: 'Recherchiere aktuelle kostenlose Cloud-GPU-Angebote, vergleiche sie mit Quellen und fasse sie zusammen.', caps: ['research'] },
  { icon: 'cube', title: '3D-Szene rendern', text: 'Erstelle mit Blender eine einfache Studio-Szene mit drei Objekten und rendere ein Vorschaubild.', caps: ['blender'] },
];

async function ensureChat(chatId: string | null, title: string, projectId: string | null, repo: RepoChoice | null = null): Promise<string> {
  if (chatId) return chatId;
  const id = makeId('chat'); const now = new Date().toISOString();
  const chat: Chat = { id, title: title.slice(0, 80) || 'Neues Gespräch', projectId, archived: false, lastMessageAt: now, createdAt: now, updatedAt: now, ...(repo ? { repo } : {}) };
  // Lokaler Cache übernimmt sofort; die Server-Bestätigung wird nicht abgewartet (schnellere erste Antwort).
  void db.value!.set(`chats/${id}`, chat as unknown as Record<string, unknown>).catch((error) => toast(`Chat konnte nicht gespeichert werden: ${error instanceof Error ? error.message : String(error)}`, 'error'));
  navigate('chat', id);
  return id;
}

function useStickToBottom(dep: unknown, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const active = useRef(enabled); active.current = enabled;
  const [away, setAway] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const onScroll = () => { const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120; stick.current = near; setAway(!near); };
    el.addEventListener('scroll', onScroll, { passive: true });
    // Inhalt wächst auch ohne neue Nachricht (Schreibmaschine, Timeline, aufklappende Gruppen) – unten bleiben, wenn man unten war.
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { if (active.current && stick.current && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight; }) : null;
    const observeChild = () => { resize?.disconnect(); if (el.firstElementChild) resize?.observe(el.firstElementChild); };
    observeChild();
    const mutation = typeof MutationObserver !== 'undefined' ? new MutationObserver(observeChild) : null;
    mutation?.observe(el, { childList: true });
    return () => { el.removeEventListener('scroll', onScroll); resize?.disconnect(); mutation?.disconnect(); };
  }, []);
  useLayoutEffect(() => { const el = ref.current; if (!el) return; if (!enabled) { el.scrollTop = 0; stick.current = true; setAway(false); return; } if (stick.current) el.scrollTop = el.scrollHeight; }, [dep, enabled]);
  return { ref, away: enabled && away, jump: () => { const el = ref.current; if (el) { stick.current = true; el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); } } };
}

function MessageView({ message, run, onWorkspace, onFile, fresh, runsLoaded }: { message: ChatMessage; run: Run | null; onWorkspace: (run: Run) => void; onFile: (run: Run, path: string) => void; fresh: boolean; runsLoaded: boolean }) {
  const [copied, setCopied] = useState(false);
  if (message.role === 'user') {
    return (
      <div class="msg msg-user">
        {message.capabilities?.length || message.attachments?.length ? <div class="msg-caps">{(message.capabilities ?? []).map((id) => { const item = capabilityById(id); return item ? <span key={id} class="cap-tag"><Icon name={item.icon} size={11} />{item.label}</span> : null; })}{(message.attachments ?? []).map((file) => <span key={file.name} class="cap-tag"><Icon name="file" size={11} />{file.name}</span>)}</div> : null}
        <div class="bubble">{message.text}</div>
        <button type="button" class="msg-copy" aria-label="Nachricht kopieren" onClick={() => void copyText(message.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}><Icon name={copied ? 'check' : 'copy'} size={13} />{copied ? 'Kopiert' : 'Kopieren'}</button>
        {message.relay ? <RelayStatus run={run} /> : run ? <RunCard run={run} onOpenWorkspace={() => onWorkspace(run)} onOpenFile={(path) => onFile(run, path)} /> : message.runId ? <div class="run-note"><Icon name="info" size={14} /> {runsLoaded ? 'Dieser Auftrag wurde gelöscht oder ist nicht mehr verfügbar.' : 'Auftrag wird geladen…'}</div> : null}
      </div>
    );
  }
  if (message.kind === 'progress') return (
    <div class="msg msg-progress">
      <div class="progress-dot" aria-hidden="true"><Icon name="agent" size={13} /></div>
      <div class="progress-body"><TypedMarkdown text={message.text} animate={fresh} /><time>{new Date(message.createdAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</time></div>
    </div>
  );
  return (
    <div class={`msg msg-assistant ${message.status === 'error' || message.status === 'blocked' ? 'msg-error' : ''}`}>
      
      <div class="msg-body">
        {message.text ? <TypedMarkdown text={message.text} animate={fresh} /> : null}
        {message.error ? <div class="run-note error"><Icon name="alert" size={15} /> {message.error}</div> : null}
        {message.sources?.length ? <SourceList sources={message.sources} /> : null}
        {message.notice ? <div class="msg-notice"><Icon name="info" size={13} /><span>{message.notice}</span></div> : null}
        <div class="msg-meta">
          {message.model ? <span>{message.model}</span> : null}
          {message.usage ? <span>{formatNumber(message.usage.inputTokens)} → {formatNumber(message.usage.outputTokens)} Tokens</span> : null}
          {message.relay ? <span>über Cloud-Worker</span> : message.runId ? <span>Agentenergebnis</span> : null}
          {message.memoryIds?.length ? <button type="button" class="memory-chip" title={(memory.value?.items ?? []).filter((item) => message.memoryIds!.includes(item.id)).map((item) => `• ${item.text}`).join('\n') || 'Erinnerungen wurden inzwischen gelöscht'} onClick={() => navigate('settings')}><Icon name="brain" size={12} />{message.memoryIds.length} {message.memoryIds.length === 1 ? 'Erinnerung' : 'Erinnerungen'}</button> : null}
          {message.text ? <button type="button" class="msg-copy" aria-label="Antwort kopieren" onClick={() => void copyText(message.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}><Icon name={copied ? 'check' : 'copy'} size={13} />{copied ? 'Kopiert' : 'Kopieren'}</button> : null}
        </div>
      </div>
    </div>
  );
}

/** Quellen, die Agentix vor der Antwort gesammelt hat (nicht vom Modell erfunden). */
function SourceList({ sources }: { sources: NonNullable<ChatMessage['sources']> }) {
  const [open, setOpen] = useState(false);
  const shown = open ? sources : sources.slice(0, 3);
  return (
    <div class="sources">
      <div class="sources-head"><Icon name="link" size={12} /><span>{sources.length} {sources.length === 1 ? 'Quelle' : 'Quellen'}</span>{sources.length > 3 ? <button type="button" class="link small" onClick={() => setOpen(!open)}>{open ? 'Weniger' : 'Alle zeigen'}</button> : null}</div>
      <ol>{shown.map((source) => <li key={source.n} value={source.n}>{source.url ? <a href={source.url} target="_blank" rel="noopener noreferrer" class="clamp1">{source.title}</a> : <span class="clamp1">{source.title}</span>}<small>{source.origin}</small></li>)}</ol>
    </div>
  );
}

/** Echte Zustände bis zum ersten Token: Modellwahl, Anfrage, Wartezeit. */
/** Beispiele, die zeigen, was Agentix kann – getippt, kurz gehalten, gelöscht, nächstes. Antippen übernimmt den Vorschlag. */
const DEMO_PROMPTS = [
  'Baue eine Landingpage für mein Café mit Reservierungsformular',
  'Zeig mir einen Sparrechner mit 200 € im Monat',
  'Vergleiche die besten kostenlosen KI-Modelle in einer Tabelle',
  'Finde und behebe die Fehler in meinem Repository',
  'Erstelle eine 3D-Szene in Blender und rendere ein Bild',
  'Plane meine Woche als Zeitachse',
  'Programmiere ein kleines 2D-Jump’n’Run als HTML-Datei',
];
function PromptTicker({ onPick }: { onPick: (text: string) => void }) {
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState(0);
  const [phase, setPhase] = useState<'type' | 'hold' | 'erase'>('type');
  const text = DEMO_PROMPTS[index];
  useEffect(() => {
    const next = () => { setIndex((current) => (current + 1) % DEMO_PROMPTS.length); setShown(0); setPhase('type'); };
    if (reduced) { const timer = setTimeout(next, 4000); return () => clearTimeout(timer); }
    if (typeof document !== 'undefined' && document.hidden) { const timer = setTimeout(() => setShown((value) => value), 1000); return () => clearTimeout(timer); }
    let timer: ReturnType<typeof setTimeout>;
    if (phase === 'type') timer = shown < text.length ? setTimeout(() => setShown(shown + 1), 32 + Math.random() * 46) : setTimeout(() => setPhase('hold'), 60);
    else if (phase === 'hold') timer = setTimeout(() => setPhase('erase'), 2400);
    else timer = shown > 0 ? setTimeout(() => setShown(Math.max(0, shown - 3)), 16) : setTimeout(next, 260);
    return () => clearTimeout(timer);
  }, [index, shown, phase, reduced]);
  return (
    <button type="button" class="ticker" onClick={() => onPick(text)} title="Als Auftrag übernehmen">
      <span class="ticker-text">{reduced ? text : text.slice(0, shown)}</span><span class={`ticker-caret ${phase === 'hold' ? 'blink' : ''}`} aria-hidden="true" />
      <span class="visually-hidden">– antippen, um diesen Vorschlag zu übernehmen</span>
    </button>
  );
}

function StreamThinking({ stream, historyLength }: { stream: StreamState; historyLength: number }) {
  const seconds = useElapsed(stream.startedAt ?? null);
  const label = stream.model?.label.split('/').pop() ?? null;
  const statuses = stream.phase === 'gathering'
    ? (stream.steps?.length ? stream.steps : ['Sammelt Quellen und Daten'])
    : stream.phase === 'routing' || !label
    ? ['Wähle ein kostenloses Modell', 'Prüfe Limits und Verfügbarkeit']
    : stream.phase === 'relay' ? [`Starte Cloud-Worker für ${label}`, 'Der Worker-Start dauert meist 30–60 s']
    : stream.phase === 'retrying' ? [`Verbindung zu ${label} wird erneut aufgebaut`]
    : [stream.notice ? `${stream.notice} – frage ${label}` : `Anfrage an ${label}`, `${label} verarbeitet deine Nachricht`, historyLength ? `Mit ${historyLength} Nachrichten Kontext` : '', stream.model?.capabilities.includes('reasoning') ? 'Reasoning-Modell: denkt vor der Antwort nach' : ''];
  return <Thinker statuses={statuses.filter(Boolean)} meta={seconds >= 2 ? `${seconds} s` : null} />;
}

/** Status einer Chat-Antwort, die über den Cloud-Worker läuft (aus dem echten Auftragsstatus). */
function RelayStatus({ run }: { run: Run | null }) {
  const startedAt = run ? Date.parse(run.createdAt) : null;
  const seconds = useElapsed(run && !['completed', 'failed', 'cancelled'].includes(run.status) ? startedAt : null);
  if (!run || ['completed', 'failed', 'cancelled'].includes(run.status)) return null;
  const text = run.status === 'running' ? (run.currentActivity ?? 'Modell antwortet') : run.workerError ? `Worker-Problem: ${run.workerError.message}` : 'Cloud-Worker startet';
  return <div class="relay-status"><Thinker statuses={[text]} meta={seconds >= 2 ? `${seconds} s` : null} /></div>;
}

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString('de-DE', { hour: '2-digit', minute: '2-digit', ...(Date.parse(iso) - Date.now() > 20 * 3600_000 ? { day: '2-digit', month: '2-digit' } : {}) }) : null);

/** Modellauswahl mit Status vorab: direkt, über Cloud-Worker, pausiert (mit Zeitpunkt) oder nicht nutzbar (mit Grund). */
function ModelChoices({ preferred, setPreferred }: { preferred: string | null; setPreferred: (key: string | null) => void }) {
  const [options, setOptions] = useState<ChatAvailability[]>(() => chatModelOptions());
  useEffect(() => { let alive = true; setOptions(chatModelOptions()); void chatModelOptionsChecked().then((list) => alive && setOptions(list)); return () => { alive = false; }; }, [providerHealth.value, models.value, secrets.value, usage.value]);
  const groups: Array<{ title: string; hint: string | null; items: ChatAvailability[] }> = [
    { title: 'Sofort verfügbar', hint: null, items: options.filter((option) => option.state === 'direct') },
    { title: 'Über Cloud-Worker', hint: 'Diese Anbieter erlauben keine Aufrufe direkt aus dem Browser. Die Antwort kommt über deinen Cloud-Worker – der Start dauert meist 30–60 s.', items: options.filter((option) => option.state === 'relay') },
    { title: 'Gerade nicht auswählbar', hint: 'Limit erreicht, Anbieter gestört oder Modell vorübergehend nicht verfügbar – Agentix nutzt sie automatisch wieder, sobald sie frei sind.', items: options.filter((option) => option.state === 'blocked') },
    { title: 'Nicht nutzbar', hint: null, items: options.filter((option) => option.state === 'unavailable') },
  ];
  const pick = (key: string | null) => setPreferred(key);
  return (
    <div class="model-list" role="radiogroup" aria-label="Modell">
      <button type="button" role="radio" aria-checked={preferred === null} class={`model-option ${preferred === null ? 'active' : ''}`} onClick={() => pick(null)}><span><strong>Automatisch</strong><small class="muted">schnellstes verfügbares kostenloses Modell, wechselt bei Ausfall selbst</small></span>{preferred === null ? <Icon name="check" size={16} /> : null}</button>
      {groups.filter((group) => group.items.length).map((group) => (
        <div class="model-group" key={group.title}>
          <div class="model-group-title">{group.title}<span class="muted"> · {group.items.length}</span></div>
          {group.hint ? <p class="muted small model-group-hint">{group.hint}</p> : null}
          {group.items.map(({ model, state, reason, until }) => {
            const disabled = state === 'blocked' || state === 'unavailable';
            const active = preferred === model.id;
            const sub = state === 'blocked' ? `${reason ?? 'pausiert'}${until ? ` · wieder ab ${time(until)}` : ''}` : state === 'unavailable' ? reason : `${model.costClass === 'paid' ? 'kostenpflichtig · zählt aufs Budget · ' : ''}${model.providerId}${model.capabilities.includes('reasoning') ? ' · Reasoning' : ''}${state === 'relay' ? ' · über Worker' : ''}`;
            return <button type="button" role="radio" aria-checked={active} aria-disabled={disabled} disabled={disabled} key={model.id} class={`model-option ${active ? 'active' : ''} ${disabled ? 'is-off' : ''}`} onClick={() => !disabled && pick(model.id)}><span><strong>{model.label.split('/').pop()}</strong><small class="muted">{sub}</small></span>{active ? <Icon name="check" size={16} /> : state === 'relay' ? <Icon name="cloud" size={15} /> : null}</button>;
          })}
        </div>
      ))}
      {!options.length ? <p class="muted small">Noch keine Modelle eingerichtet – unter „KI einrichten“ einen kostenlosen Anbieter hinzufügen.</p> : null}
    </div>
  );
}

/** Kompakte Limit-Anzeige direkt im Chat (aufklappbares Panel). */
function LimitButton({ modelKey, agent, preferred, setPreferred }: { modelKey: string | null; agent: boolean; preferred: string | null; setPreferred: (key: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const now = useNow(10_000);
  const [snapshots, setSnapshots] = useState<ResourceSnapshot[]>([]);
  const model = models.value.find((item) => item.id === modelKey) ?? null;
  useEffect(() => { if (!model) { setSnapshots([]); return; } let alive = true; void resources.snapshots(model.providerId, model.modelId, undefined, true).then((value) => alive && setSnapshots(value)); return () => { alive = false; }; }, [model?.id, open, usage.value]);
  const health = model ? new HealthBook(providerHealth.value).entry(model.providerId, model.id) : null;
  const availability = describeAvailability(snapshots, health, now);
  const free = freeShare(availability);
  const worst = free == null ? null : 1 - free;
  const onlineWorkers = workers.value.filter((worker) => worker.status !== 'offline' && now - Date.parse(worker.heartbeatAt) < 5 * 60_000);
  const activeRuns = runs.value.filter((run) => ['running', 'waiting', 'ready'].includes(run.status));
  const todayTokens = usage.value.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0);
  const warnings = snapshots.filter((snapshot) => ['warn', 'critical', 'blocked', 'exhausted'].includes(snapshot.status));
  const thresholds = effectiveSettings.value.resourceProtection.thresholds;
  return (
    <>
      <button type="button" class={`model-pick ${availability.state === 'blocked' ? 'blocked' : worst != null && worst >= thresholds.warn ? 'warn' : ''}`} onClick={() => setOpen(true)} aria-label={`Modell und Limits – ${availability.headline}`} title={availability.headline}>
        <span class="clamp1">{agent ? 'Agent · ' : ''}{model ? model.label.split('/').pop() : 'Auto'}</span>
        {worst != null ? <span class="usage-ring" style={{ '--p': Math.min(1, worst) } as Record<string, number>} aria-hidden="true" /> : null}
        <Icon name="down" size={13} />
      </button>
      <Sheet open={open} title="Modell & Limits" onClose={() => setOpen(false)}>
        <div class="limit-panel">
          {!agent ? (
            <section><h3>Modell für diesen Chat</h3>
              <ModelChoices preferred={preferred} setPreferred={setPreferred} />
            </section>
          ) : <section><h3>Agentenmodell</h3><p class="muted small">Agenten nutzen automatisch das beste kostenlose Modell mit Werkzeugen und wechseln bei Limits. Den Wechselmodus legst du über „+“ fest.</p></section>}
          <section><h3>Aktuelles Modell</h3><p><strong>{model?.label ?? 'Automatische Auswahl'}</strong>{model ? <span class="muted"> · {model.providerId}</span> : null}</p>
            {model ? <AvailabilityView availability={availability} /> : null}
          </section>
          <section><h3>Heute</h3><div class="res-row"><span>Tokenverbrauch (alle Modelle)</span><strong>{formatNumber(todayTokens)}</strong><QualityBadge quality="DIRECTLY_MEASURED" /></div><div class="res-row"><span>Anfragen</span><strong>{formatNumber(usage.value.reduce((sum, row) => sum + row.requests, 0))}</strong></div></section>
          <section><h3>Worker</h3>{onlineWorkers.length ? onlineWorkers.map((worker) => { const session = workerSnapshots(worker, now, thresholds).find((item) => item.type === 'worker-session'); return <div class="res-row" key={worker.id}><span>{worker.label}</span><strong>{session?.remaining != null ? `noch ${formatDuration(session.remaining)}` : 'Laufzeit UNKNOWN'}</strong>{session ? <QualityBadge quality={session.quality} /> : null}</div>; }) : <p class="muted small">Kein Worker aktiv. Aufträge starten einen Worker bei Bedarf.</p>}</section>
          <section><h3>Aufträge</h3><div class="res-row"><span>Aktiv / wartend</span><strong>{activeRuns.length}</strong></div>{activeRuns.slice(0, 3).map((run) => <div class="res-row" key={run.id}><span class="clamp1">{run.title}</span><strong>{run.lastCheckpointAt ? `Checkpoint ${relTime(run.lastCheckpointAt, now)}` : 'noch kein Checkpoint'}</strong></div>)}<p class="muted small">Nächster Checkpoint: nach Abschluss der laufenden Aufgabe, spätestens nach 10 Werkzeugaufrufen oder vor dem Sitzungsende.</p></section>
          {warnings.length ? <section><h3>Warnungen</h3>{warnings.map((snapshot) => <div class="run-note" key={snapshot.resourceId}><Icon name="alert" size={14} /> {snapshot.label}: {snapshot.status === 'exhausted' ? 'erschöpft' : `${Math.round((snapshot.ratio ?? 0) * 100)} %`}</div>)}</section> : null}
          <Button variant="ghost" icon="gauge" onClick={() => { setOpen(false); navigate('resources'); }}>Ressourcen-Dashboard öffnen</Button>
        </div>
      </Sheet>
    </>
  );
}

export const SWITCH_MODE_LABEL: Record<ModelPolicy['mode'], { title: string; text: string }> = {
  auto: { title: 'Automatic Smart Switch', text: 'Bei Limit oder Ausfall übernimmt automatisch das beste geeignete kostenlose Modell.' },
  ask: { title: 'Ask Before Switching', text: 'Agentix sichert den Stand und schlägt geeignete Modelle vor – du wählst aus.' },
  lock: { title: 'Manual Model Lock', text: 'Nur das gewählte Modell arbeitet. Ist es nicht verfügbar, wird der Auftrag gesichert und pausiert.' },
};

function ModesSheet({ open, onClose, caps, onToggle, capList, agent, setAgent, policy, setPolicy, projectId, setProjectId, onSaveTemplate }: { open: boolean; onClose: () => void; caps: string[]; onToggle: (item: CapabilityDefinition) => void; capList: CapabilityDefinition[]; agent: boolean; setAgent: (value: boolean) => void; policy: ModelPolicy; setPolicy: (policy: ModelPolicy) => void; projectId: string | null; setProjectId: (id: string | null) => void; onSaveTemplate: (() => void) | null }) {
  const toolModels = models.value.filter((model) => model.enabled && model.capabilities.includes('tools') && model.costClass !== 'paid');
  return (
    <Sheet open={open} title="Fähigkeiten & Optionen" onClose={onClose}>
      <label class="field"><span class="field-label">Projekt</span><select value={projectId ?? ''} onChange={(event) => setProjectId((event.target as HTMLSelectElement).value || null)} aria-label="Projekt">
        <option value="">Kein Projekt</option>{projects.value.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select></label>
      <Toggle checked={agent} onChange={setAgent} label="Agentenmodus (Cloud-Worker)" description="Der Auftrag wird dauerhaft gespeichert und von einem Cloud-Worker mit echten Werkzeugen bearbeitet – auch wenn du die App schließt." />
      {agent ? (
        <div class="switch-modes" role="radiogroup" aria-label="Modellwechsel">
          <h3>Modellwechsel bei Limits</h3>
          {(Object.keys(SWITCH_MODE_LABEL) as Array<ModelPolicy['mode']>).map((mode) => (
            <button type="button" role="radio" aria-checked={policy.mode === mode} key={mode} class={`mode-item ${policy.mode === mode ? 'active' : ''}`} onClick={() => setPolicy({ mode, lockedModel: mode === 'lock' ? policy.lockedModel ?? toolModels[0]?.id ?? null : null })}><strong>{SWITCH_MODE_LABEL[mode].title}</strong><small>{SWITCH_MODE_LABEL[mode].text}</small></button>
          ))}
          {policy.mode === 'lock' ? <select value={policy.lockedModel ?? ''} onChange={(event) => setPolicy({ mode: 'lock', lockedModel: (event.target as HTMLSelectElement).value || null })} aria-label="Festgelegtes Modell">{toolModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</select> : null}
        </div>
      ) : null}
      <p class="muted small">Tipp: Im Eingabefeld „@“ tippen, um Fähigkeiten direkt zu wählen.</p>
      <CapabilityList selected={caps} onToggle={onToggle} list={capList} />
      <div class="sheet-actions">{onSaveTemplate ? <Button variant="ghost" icon="history" onClick={() => { onSaveTemplate(); onClose(); }}>Als Vorlage speichern</Button> : null}<Button variant="primary" onClick={onClose}>Fertig</Button></div>
    </Sheet>
  );
}

export function ChatView({ chatId }: { chatId: string | null }) {
  const chat = chats.value.find((item) => item.id === chatId) ?? null;
  // Neueste Nachrichten zuerst laden (lange Chats), ältere auf Wunsch nachladen.
  const [msgLimit, setMsgLimit] = useState(200);
  useEffect(() => setMsgLimit(200), [chatId]);
  const latest = useQuery<ChatMessage>(chatId ? `chats/${chatId}/messages` : null, { orderBy: ['createdAt', 'desc'], limit: msgLimit });
  const [repaired, setRepaired] = useState<ChatMessage[] | null>(null);
  useEffect(() => { setRepaired(null); }, [chatId]);
  // Nachrichten ohne createdAt fehlen in sortierten Abfragen: einmal ungefiltert prüfen und Feld nachtragen.
  useEffect(() => {
    if (!chatId || !db.value || latest === undefined || latest.length) return;
    let alive = true;
    void db.value.query<ChatMessage>(`chats/${chatId}/messages`, { limit: 500 }).then(async (rows) => {
      if (!alive || !rows.length) return;
      const fallback = chat?.createdAt ?? new Date(0).toISOString();
      const fixed = rows.map((row, index) => ({ ...row, createdAt: typeof row.createdAt === 'string' ? row.createdAt : new Date(Date.parse(fallback) + index).toISOString() }));
      setRepaired(fixed);
      await db.value?.batch(fixed.filter((_row, index) => typeof rows[index].createdAt !== 'string').map((row) => ({ type: 'update' as const, path: `chats/${chatId}/messages/${row.id}`, data: { createdAt: row.createdAt } }))).catch(() => undefined);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [chatId, latest?.length]);
  const messages = useMemo(() => (latest === undefined ? undefined : latest.length ? [...latest].reverse() : repaired ? [...repaired].sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : latest), [latest, repaired]);
  const hasOlder = (latest?.length ?? 0) >= msgLimit;
  // Aufträge dieses Chats direkt abfragen – die globale Liste enthält nur die zuletzt geänderten.
  const ownRuns = useQuery<Run>(chatId && cloud.value ? 'runs' : null, { where: [['chatId', '==', chatId]] });
  const chatRuns = useMemo(() => {
    const map = new Map<string, Run>();
    for (const run of ownRuns ?? []) map.set(run.id, run);
    for (const run of runs.value) if (run.chatId === chatId) map.set(run.id, run);
    return [...map.values()];
  }, [runs.value, ownRuns, chatId]);
  const [text, setText] = useState('');
  const [agent, setAgent] = useState(false);
  const [repo, setRepo] = useState<RepoChoice | null>(chat?.repo ?? null);
  const [repoAsk, setRepoAsk] = useState<{ question: string | null; prompt: string | null } | null>(null);
  const repoSkipped = useRef(new Set<string>());
  const [caps, setCaps] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  // Agentenmodus, den eine Fähigkeit eingeschaltet hat (wird beim Entfernen wieder ausgeschaltet).
  const autoAgent = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const capList = useCapabilityList();
  const [modesOpen, setModesOpen] = useState(false);
  const [policy, setPolicy] = useState<ModelPolicy>(effectiveSettings.value.modelSwitch ?? { mode: 'auto', lockedModel: null });
  const [projectId, setProjectId] = useState<string | null>(chat?.projectId ?? null);
  const [stream, setStream] = useState<StreamState | null>(null);
  const [busy, setBusy] = useState(false);
  const [preferred, setPreferred] = useState<string | null>(effectiveSettings.value.defaultChatModel);
  const [chatModel, setChatModel] = useState<string | null>(null);
  // Eingestelltes oder entferntes Wunschmodell nicht weiter anbieten – zurück zur automatischen Auswahl.
  useEffect(() => { if (preferred && models.value.length && !models.value.some((item) => item.id === preferred && item.enabled && !item.stale)) setPreferred(null); }, [models.value, preferred]);
  const [workspaceRun, setWorkspaceRun] = useState<string | null>(null);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>(() => (typeof window !== 'undefined' && window.matchMedia('(min-width: 1100px)').matches ? 'live' : 'activity'));
  const [mobileWorkspace, setMobileWorkspace] = useState(false);
  const abort = useRef<AbortController | null>(null);
  // Nur Antworten, die während dieser Ansicht eintreffen, werden getippt – ältere erscheinen sofort.
  const mountedAt = useRef(Date.now());
  const input = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text); textRef.current = text;
  const dictation = useDictation({ getText: () => textRef.current, setText: (value) => { setText(value); setTimeout(() => input.current?.focus(), 0); }, onError: (message) => toast(message, 'error'), onInfo: (message) => toast(message) });
  const desktop = useMedia('(min-width: 1100px)');
  const wide = useMedia('(min-width: 1640px)');
  const roomy = useMedia('(min-width: 900px)');
  const touch = useMedia('(pointer: coarse)');


  const previousChat = useRef(chatId);
  useEffect(() => {
    setProjectId(chat?.projectId ?? null); setRepo(chat?.repo ?? null); setWorkspaceRun(null); setStream(null); mountedAt.current = Date.now();
    // Anderer Chat: Fähigkeiten und Anhänge gehören zum vorherigen. (Neu angelegter Chat beim ersten Senden behält sie.)
    if (previousChat.current !== null && previousChat.current !== chatId) { setCaps([]); setAttachments([]); if (autoAgent.current) { setAgent(false); autoAgent.current = false; } }
    previousChat.current = chatId;
  }, [chatId]);
  useEffect(() => { if (chat) setRepo(chat.repo ?? null); }, [chat?.repo?.owner, chat?.repo?.name]);
  const githubReady = cloud.value && Boolean(effectiveSettings.value.github || secrets.value?.GITHUB_PAT);
  const saveRepo = (next: RepoChoice | null) => {
    setRepo(next);
    if (chatId) void db.value?.update(`chats/${chatId}`, { repo: next, updatedAt: new Date().toISOString() }).catch((error) => toast(errorMessage(error), 'error'));
  };
  // Vorbelegung aus Befehlspalette oder Vorlage übernehmen
  useEffect(() => {
    const preset = composerPreset.value; if (!preset) return;
    composerPreset.value = null;
    if (preset.agent && !cloud.value) toast('Agentenaufträge brauchen die Cloud-Anmeldung.', 'error');
    setAgent(preset.agent && cloud.value); autoAgent.current = false; setCaps(preset.capabilities ?? capabilitiesFromModes(preset.modes)); setText(preset.text);
    if (preset.projectId !== undefined) setProjectId(preset.projectId ?? null);
    if (preset.repo !== undefined) setRepo(preset.repo ?? null);
    setTimeout(() => input.current?.focus(), 50);
  }, [composerPreset.value]);
  const saveTemplate = async () => {
    const title = text.split('\n')[0].slice(0, 60);
    const template: WorkflowTemplate = { id: makeId('tpl'), title, prompt: text, agent, modes: planExecution(caps, text, agent).modes, capabilities: caps, projectId, modelPolicy: agent ? policy : null, createdAt: new Date().toISOString() };
    await saveSettings({ templates: [template, ...(effectiveSettings.value.templates ?? [])].slice(0, 30) });
    toast(`Vorlage „${title}“ gespeichert – abrufbar auf der Startseite und mit ⌘K.`, 'success');
  };
  useEffect(() => { void chooseChatModel(preferred).then((route) => setChatModel(route.chosen?.id ?? null)); }, [preferred, models.value, secrets.value]);
  useLayoutEffect(() => { const el = input.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 220)}px`; } }, [text]);
  const activeRun = chatRuns.find((run) => run.id === workspaceRun) ?? [...chatRuns].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  // Agentenergebnis erst nach Abschluss zeigen – aber nur ausblenden, wenn der Auftrag bekannt und noch offen ist.
  const visibleMessages = (messages ?? []).filter((message) => { if (message.kind === 'progress' && message.runId && chatRuns.some((run) => run.id === message.runId)) return false; if (!(message.runId && message.role === 'assistant') || message.kind === 'progress' || message.relay) return true; const run = chatRuns.find((item) => item.id === message.runId); return !run || run.status === 'completed'; });

  const agentModel = useMemo(() => models.value.filter((model) => model.enabled && model.capabilities.includes('tools')).sort((a, b) => b.qualityTier - a.qualityTier)[0] ?? null, [models.value]);
  const agentModes = planExecution(caps, text, true).modes;
  const modeIssues = agent && agentModes.length ? checkModeSupport(agentModes, agentModel, TOOL_SPECS.map((tool) => tool.name), { reasoningSupported: Boolean(agentModel?.capabilities.includes('reasoning')) }) : [];

  /** Fähigkeit aktivieren: Ersetzungsregeln, automatische Agentenaktivierung, Dateiauswahl. */
  const activate = (item: CapabilityDefinition, current = caps): string[] | null => {
    const missing = capabilityMissing(item, capabilityEnv());
    if (missing && item.tier === 'agent') { toast(`${item.label}: ${missing}`, 'error'); return null; }
    const { selected, note } = addCapability(current, item.id);
    if (note) toast(note);
    setCaps(selected);
    if (item.tier === 'agent' && !agent) { setAgent(true); autoAgent.current = true; toast('Agentenmodus wurde aktiviert, da diese Funktion autonome Werkzeugausführung benötigt.'); }
    if (item.id === 'files' && !attachments.length) setTimeout(() => fileInput.current?.click(), 0);
    if (item.requires.access.includes('github') && !repo && githubReady) setRepoAsk({ question: `${item.label} braucht ein Repository. Welches?`, prompt: null });
    return selected;
  };
  const deactivate = (id: string) => {
    const next = caps.filter((other) => other !== id);
    setCaps(next);
    if (id === 'files') setAttachments([]);
    if (autoAgent.current && !next.some((other) => capabilityById(other)?.tier === 'agent')) { setAgent(false); autoAgent.current = false; toast('Agentenmodus wieder aus – keine Fähigkeit braucht ihn mehr.'); }
  };
  const toggleCap = (item: CapabilityDefinition) => (caps.includes(item.id) ? deactivate(item.id) : void activate(item));
  const pickMention = (item: CapabilityDefinition) => {
    const el = input.current; const caret = el?.selectionStart ?? text.length;
    if (mention) { const next = `${text.slice(0, mention.start)}${text.slice(caret)}`.replace(/^\s+/, ''); setText(next); setTimeout(() => { el?.focus(); const at = Math.min(mention.start, next.length); el?.setSelectionRange(at, at); }, 0); }
    setMention(null); setMentionIndex(0);
    activate(item);
  };
  const onFiles = async (files: FileList | null) => {
    if (!files?.length) { if (!attachments.length) setCaps((current) => current.filter((id) => id !== 'files')); return; }
    const read: Attachment[] = [];
    for (const file of [...files].slice(0, 5)) { try { read.push(await readAttachment(file)); } catch (error) { toast(errorMessage(error), 'error'); } }
    if (read.length) { setAttachments((current) => [...current.filter((item) => !read.some((next) => next.name === item.name)), ...read].slice(0, 5)); if (!caps.includes('files')) setCaps((current) => [...current, 'files']); }
  };

  const send = async (override?: { text: string; caps?: string[]; repo?: RepoChoice | null }) => {
    const raw = (override?.text ?? text).trim();
    if (!raw || busy) return;
    // „@Fähigkeit“ im Text (getippt ohne Menü oder eingefügt) wird aktiviert und aus dem Text genommen.
    const parsed = extractMentions(raw, capList);
    let useCaps = override?.caps ?? caps;
    for (const id of parsed.ids) useCaps = addCapability(useCaps, id).selected;
    const prompt = parsed.text || raw;
    const useRepo = override && 'repo' in override ? override.repo ?? null : repo;
    const plan = planExecution(useCaps, prompt, agent && !autoAgent.current);
    let useAgent = plan.agent;
    if (useAgent && !agent) {
      if (!cloud.value) { toast('Agentenaufträge brauchen die Cloud-Anmeldung.', 'error'); return; }
      setAgent(true); autoAgent.current = true;
      toast(plan.reason ? `Agentenmodus wurde aktiviert: ${plan.reason}` : 'Agentenmodus wurde aktiviert, da diese Funktion autonome Werkzeugausführung benötigt.');
    }
    // Will jemand mit einem Repository arbeiten und es ist keins gewählt: erst fragen, welches (mit allen freigegebenen).
    const needsRepo = repoIntent(prompt) || useCaps.some((id) => capabilityById(id)?.requires.access.includes('github'));
    if (!useRepo && githubReady && needsRepo && !repoSkipped.current.has(chatId ?? 'new') && !(override && 'repo' in override)) {
      if (useCaps !== caps) setCaps(useCaps);
      setText(prompt);
      const readOnly = !useAgent && useCaps.some((id) => capabilityById(id)?.chat?.pipeline === 'repo');
      setRepoAsk({ question: readOnly ? 'Welches Repository soll ich lesen?' : cloud.value ? 'Mit welchem Repository soll ich arbeiten? Für Zugriff auf Dateien, Branches und Pull Requests startet Agentix den Agentenmodus.' : 'Mit welchem Repository soll ich arbeiten?', prompt });
      return;
    }
    // Repository gewählt und es geht um Änderungen: nur Agenten haben Werkzeuge dafür.
    if (useRepo && !useAgent && cloud.value && override && 'repo' in override && repoIntent(prompt) && !useCaps.some((id) => capabilityById(id)?.chat?.pipeline === 'repo')) { useAgent = true; setAgent(true); }
    dictation.cancel();
    setBusy(true); setText(''); setMention(null);
    const sentAttachments = attachments;
    try {
      const id = await ensureChat(chatId, prompt.split('\n')[0], projectId, useRepo);
      if (useAgent) {
        // Gewähltes Chatmodell behalten, wenn es Werkzeuge aufrufen kann; sonst ehrlich sagen, warum gewechselt wird.
        const chosen = models.value.find((item) => item.id === preferred) ?? null;
        const kept = keepModel(chosen, ['tools']);
        if (chosen && !kept.keep && policy.mode !== 'lock') toast(`${kept.reason} – der Agent nutzt automatisch ein Modell mit Werkzeugen.`);
        const preferredModel = policy.mode === 'lock' ? policy.lockedModel : kept.keep ? chosen!.id : effectiveSettings.value.defaultAgentModel;
        // Auftragstext bleibt unter der Grenze der Datenbankregeln (40 000 Zeichen).
        const perFile = sentAttachments.length ? Math.max(500, Math.floor((38_000 - prompt.length) / sentAttachments.length) - 60) : 0;
        const attachmentText = sentAttachments.length ? `\n\nAngehängte Dateien:\n${sentAttachments.map((file) => `--- ${file.name} ---\n${file.text.length > perFile ? `${file.text.slice(0, perFile)}\n… (gekürzt)` : file.text}`).join('\n\n')}` : '';
        const { run } = await startAgentRun({ chatId: id, prompt: `${prompt}${attachmentText}`, displayText: prompt, modes: plan.modes, capabilities: useCaps, projectId, repo: useRepo, preferredModel, modelPolicy: policy });
        setWorkspaceRun(run.id);
      } else {
        abort.current = new AbortController();
        await sendDirectMessage(id, messages ?? [], prompt, preferred, setStream, abort.current.signal, useRepo, { plan, capabilities: useCaps, attachments: sentAttachments });
        setStream(null);
      }
      if (sentAttachments.length) { setAttachments([]); setCaps((current) => current.filter((other) => other !== 'files')); }
    } catch (error) { toast(error instanceof Error ? error.message : String(error), 'error'); setText(prompt); }
    finally { setBusy(false); abort.current = null; }
  };

  const openWorkspace = (run: Run) => { setWorkspaceRun(run.id); if (!desktop) setMobileWorkspace(true); };
  const empty = !chatId || (messages && !messages.length && !stream);
  const { ref: scrollRef, jump, away } = useStickToBottom(`${chatId}:${messages?.length}:${stream?.text.length}:${chatRuns.map((run) => run.updatedAt).join()}`, !empty);

  // Als Element (nicht als Komponente), damit es beim Tippen nicht neu montiert wird.
  const starters = (
    <div class="starters">
              <TemplateRow onUse={(template) => { setAgent(template.agent && cloud.value); autoAgent.current = false; setCaps(template.capabilities ?? capabilitiesFromModes(template.modes)); setText(template.prompt); if (template.modelPolicy) setPolicy(template.modelPolicy); setProjectId(template.projectId); setTimeout(() => input.current?.focus(), 50); }} />
        <div class="suggestions">{SUGGESTIONS.map((item) => (
          <button type="button" key={item.title} class="suggestion" onClick={() => { const needsCloud = item.caps.some((id) => capabilityById(id)?.tier === 'agent'); if (needsCloud && !cloud.value) { setText(item.text); return; } void send({ text: item.text, caps: item.caps }); }}>
            <Icon name={item.icon} size={18} /><strong>{item.title}</strong><small>{item.text}</small>
          </button>
        ))}</div>
    </div>
  );
  return (
    <div class={`chat-layout ${desktop && activeRun ? 'with-workspace' : ''} ${wide && activeRun ? 'with-deck' : ''}`}>
      <section class={`chat-main ${empty && roomy ? 'centered' : ''}`}>
        <div class="chat-scroll" ref={scrollRef}>
          {empty ? (
            <div class="welcome">
              <div class="welcome-orb" aria-hidden="true"><span class="orb-ring" /><span class="orb-core"><Icon name="logo" size={26} /></span></div>
              <h1>Was bauen wir <em>heute{effectiveSettings.value.personalization?.enabled !== false && effectiveSettings.value.personalization?.userName?.trim() ? `, ${effectiveSettings.value.personalization.userName.trim()}` : ''}?</em></h1>
              <PromptTicker onPick={(value) => { setText(value); setTimeout(() => input.current?.focus(), 30); }} />
              {!cloud.value ? <div class="run-note"><Icon name="cloud" size={15} /> Melde dich an, damit Agenten in der Cloud weiterarbeiten.</div> : null}
              {cloud.value && !effectiveSettings.value.github?.installedAt ? <div class="run-note"><Icon name="settings" size={15} /> Noch kein Cloud-Worker eingerichtet. <button type="button" class="link" onClick={() => navigate('setup')}>Einrichten</button></div> : null}
              {!roomy ? starters : null}
            </div>
          ) : (
            <div class="messages" key={chatId ?? 'new'}>
              {messages === undefined ? <p class="muted center">Lädt…</p> : null}
              {hasOlder ? <button type="button" class="link small center older-btn" onClick={() => setMsgLimit(msgLimit + 200)}>Ältere Nachrichten laden</button> : null}
              {visibleMessages.map((message) => <MessageView key={message.id} runsLoaded={!cloud.value || ownRuns !== undefined} fresh={message.role === 'assistant' && Date.parse(message.createdAt) > mountedAt.current - 1500} message={message} run={message.role === 'user' && message.runId ? chatRuns.find((run) => run.id === message.runId) ?? null : null} onWorkspace={openWorkspace} onFile={(run) => openWorkspace(run)} />)}
              {stream ? (
                <div class="msg msg-assistant streaming">
                  
                  <div class="msg-body">{stream.text ? <TypedMarkdown text={stream.text} animate streaming={!stream.done} /> : !stream.error ? <StreamThinking stream={stream} historyLength={messages?.length ?? 0} /> : null}{stream.error ? <div class="run-note error">{stream.error}</div> : null}</div>
                </div>
              ) : null}
            </div>
          )}
        </div>
        {away ? <button type="button" class="jump-btn" onClick={jump} aria-label="Zum Ende springen"><Icon name="down" size={16} /></button> : null}
        <form class="composer-wrap" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          {!desktop && activeRun ? <button type="button" class={`workspace-bar ${['ready', 'running'].includes(activeRun.status) ? 'shimmer' : ''}`} onClick={() => setMobileWorkspace(true)}><span class={`run-orb ${activeRun.status}`} /><span class="clamp1">{activeRun.currentActivity || activeRun.title}</span><strong>Arbeitsbereich</strong><Icon name="chevron" size={14} /></button> : null}
          {modeIssues.length ? <div class="mode-issues">{modeIssues.map((issue) => <div key={issue.mode + issue.message} class={`run-note ${issue.severity === 'blocking' ? 'error' : ''}`}><Icon name="alert" size={14} /> {MODES.find((mode) => mode.id === issue.mode)?.label}: {issue.message}</div>)}</div> : null}
          <div class={`composer ${agent ? 'agent' : ''} ${dictation.active ? 'dictating' : ''}`}>
            {mention ? <MentionMenu query={mention.query} index={mentionIndex} list={capList} onPick={pickMention} onHover={setMentionIndex} /> : null}
            <CapabilityChips selected={caps} attachments={attachments} onRemove={deactivate} onRemoveFile={(name) => { const rest = attachments.filter((file) => file.name !== name); setAttachments(rest); if (!rest.length) deactivate('files'); }} />
            <textarea ref={input} value={text} rows={1} enterkeyhint={touch ? 'enter' : 'send'} placeholder={dictation.busy ? 'Wird transkribiert …' : dictation.state === 'recording' ? 'Aufnahme läuft …' : dictation.active ? 'Ich höre zu …' : agent ? 'Was sollen deine Agenten bauen?' : 'Frag etwas – oder @ für Fähigkeiten'} aria-label="Nachricht"
              role="combobox" aria-expanded={Boolean(mention)} aria-controls="mention-menu" aria-autocomplete="list" aria-activedescendant={mention ? `mention-${mentionPick(mention.query, mentionIndex, capList)?.id ?? ''}` : undefined}
              onInput={(event) => { const el = event.target as HTMLTextAreaElement; if (dictation.active) dictation.cancel(); setText(el.value); const next = mentionAt(el.value, el.selectionStart ?? el.value.length); setMention(next); if (!next || next.query !== mention?.query) setMentionIndex(0); }}
              onBlur={() => setTimeout(() => setMention(null), 150)}
              onKeyDown={(event) => {
                if (mention) {
                  const count = mentionCount(mention.query, capList);
                  if (event.key === 'ArrowDown' && count) { event.preventDefault(); setMentionIndex((mentionIndex + 1) % count); return; }
                  if (event.key === 'ArrowUp' && count) { event.preventDefault(); setMentionIndex((mentionIndex - 1 + count) % count); return; }
                  if ((event.key === 'Enter' || event.key === 'Tab') && count && !event.isComposing) { event.preventDefault(); const item = mentionPick(mention.query, mentionIndex, capList); if (item) pickMention(item); return; }
                  if (event.key === 'Escape') { event.preventDefault(); setMention(null); return; }
                }
                if (event.key === 'Enter' && !event.shiftKey && !touch && !event.isComposing) { event.preventDefault(); void send(); }
              }} />
            <input ref={fileInput} type="file" multiple hidden accept=".txt,.md,.markdown,.csv,.tsv,.json,.yaml,.yml,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.java,.kt,.cs,.go,.rs,.rb,.php,.c,.h,.cpp,.hpp,.swift,.sql,.sh,.toml,.ini,.log,.gd,.tscn,text/*,application/json" onChange={(event) => { const el = event.target as HTMLInputElement; void onFiles(el.files); el.value = ''; }} />
            <div class="composer-bar">
              <div class="composer-left">
                <IconButton icon="plus" label="Fähigkeiten und Optionen" class={`composer-plus ${caps.length ? 'active' : ''}`} onClick={() => setModesOpen(true)} />
                <button type="button" class={`agent-toggle ${agent ? 'on' : ''}`} aria-pressed={agent} title="Agentenmodus: arbeitet mit echten Werkzeugen in der Cloud" onClick={() => { if (!agent && !cloud.value) { toast('Agentenaufträge brauchen die Cloud-Anmeldung.', 'error'); return; } if (agent && caps.some((id) => capabilityById(id)?.tier === 'agent')) { toast('Eine gewählte Fähigkeit braucht den Agentenmodus – erst die Fähigkeit entfernen.'); return; } autoAgent.current = false; setAgent(!agent); }}><Icon name="agent" size={15} /><span>Agent</span></button>
                {repo ? <button type="button" class="chip project-chip repo-chip" onClick={() => setRepoAsk({ question: null, prompt: null })} title={`Repository: ${repo.owner}/${repo.name} – ändern`}><Icon name="git" size={13} /><span class="clamp1">{repo.name}</span></button> : githubReady ? <IconButton icon="git" label="Repository wählen" class="composer-plus" onClick={() => setRepoAsk({ question: null, prompt: null })} /> : null}
                {projectId ? <button type="button" class="chip project-chip" onClick={() => setModesOpen(true)} title="Projekt ändern"><Icon name="folder" size={13} /><span class="clamp1">{projects.value.find((item) => item.id === projectId)?.name ?? 'Projekt'}</span></button> : null}
              </div>
              <div class="composer-right">
                <LimitButton modelKey={agent ? agentModel?.id ?? null : chatModel} agent={agent} preferred={preferred} setPreferred={setPreferred} />
                {dictation.state !== 'unsupported' || !text.trim() ? <button type="button" class={`mic ${dictation.active ? 'live' : ''} ${dictation.hearing ? 'hearing' : ''} ${dictation.busy ? 'busy' : ''} ${dictation.state === 'recording' ? 'rec' : ''} ${dictation.state === 'needs-setup' ? 'needs-setup' : ''}`} style={{ '--lvl': dictation.level } as Record<string, number>} disabled={dictation.busy} aria-pressed={dictation.active} aria-label={dictation.busy ? 'Wird transkribiert' : dictation.active ? (dictation.state === 'recording' ? 'Aufnahme beenden und transkribieren' : 'Diktat beenden') : 'Diktieren'} title={dictation.state === 'needs-setup' ? 'Diktat braucht einen Transkriptionsdienst (Groq oder Gemini)' : dictation.active ? 'Diktat beenden' : 'Diktieren'} onClick={() => (dictation.active ? dictation.stop() : dictation.start())}>
                  {dictation.busy ? <span class="spinner" aria-hidden="true" /> : dictation.active ? <span class="mic-bars" aria-hidden="true"><i /><i /><i /><i /></span> : <Icon name="mic" size={18} />}
                </button> : null}
                {stream && !stream.done ? <IconButton icon="stop" label="Antwort stoppen" class="send stop" onClick={() => abort.current?.abort()} /> : <button type="submit" class={`send ${text.trim() ? 'ready' : ''}`} disabled={!text.trim() || busy} aria-label="Senden"><Icon name="send" size={18} /></button>}
              </div>
            </div>
          </div>
          {empty && roomy ? starters : null}
          <RepoPicker open={repoAsk != null} question={repoAsk?.question ?? null} current={repo}
            onClose={() => setRepoAsk(null)}
            onPick={(picked) => {
              const pendingPrompt = repoAsk?.prompt ?? null;
              setRepoAsk(null);
              if (!picked && pendingPrompt) repoSkipped.current.add(chatId ?? 'new');
              saveRepo(picked);
              if (pendingPrompt) void send({ text: pendingPrompt, caps, repo: picked });
            }} />
          <p class="composer-foot">{dictation.busy ? 'Wird transkribiert …' : dictation.state === 'recording' ? 'Aufnahme läuft – erneut tippen, um sie zu transkribieren.' : dictation.active ? 'Diktat läuft – erneut tippen zum Beenden.' : agent ? 'Läuft in der Cloud weiter, auch wenn du die App schließt.' : 'Nur kostenlose Modelle. KI kann Fehler machen.'}</p>
        </form>
      </section>
      {desktop && activeRun ? <aside class="workspace-pane"><WorkspacePanel run={activeRun} tab={workspaceTab} onTab={setWorkspaceTab} deckColumn={wide} /></aside> : null}
      {wide && activeRun ? <aside class="deck-pane" aria-label="Live-Ansicht"><LiveDeck run={activeRun} column /></aside> : null}
      <Sheet open={!desktop && mobileWorkspace && Boolean(activeRun)} title="Arbeitsbereich" onClose={() => setMobileWorkspace(false)} wide>{activeRun ? <WorkspacePanel run={activeRun} tab={workspaceTab} onTab={setWorkspaceTab} /> : null}</Sheet>
      <ModesSheet open={modesOpen} onClose={() => setModesOpen(false)} caps={caps} onToggle={toggleCap} capList={capList} policy={policy} setPolicy={setPolicy} projectId={projectId} setProjectId={setProjectId} onSaveTemplate={text.trim().length > 8 ? () => void saveTemplate() : null} agent={agent} setAgent={(value) => { if (value && !cloud.value) { toast('Agentenaufträge brauchen die Cloud-Anmeldung.', 'error'); return; } setAgent(value); }} />
    </div>
  );
}
