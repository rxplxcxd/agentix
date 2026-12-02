import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { fileActivity, groupEvents, isVisualEvent, toolLabel, type ActivityGroup } from '../../core/events';
import { workerSnapshots } from '../../core/resources/worker';
import { buildTree, progressOf, type TaskTreeNode } from '../../core/tasks';
import type { AgentEvent, AgentInstance, Artifact, Checkpoint, FileOp, HandoffRecord, ModelPolicy, Run, TaskNode } from '../../core/types';
import { RATING_LABEL } from '../../core/supervisor/compat';
import { TRIGGER_LABEL } from '../../core/supervisor/switch';
import { formatBytes, formatDuration, formatNumber } from '../../core/util';
import { clock, relTime, useNow, useQuery } from '../hooks';
import { answerApproval, buildRunReport, buildRunTranscript, cancelRun, chooseModelSwitch, continueRun, dispatches, downloadText, githubClient, pauseRun, requestModelSwitch, resumeRun, sendInstruction, setRunModelPolicy, setRunPriority } from '../services/runs';
import { db, effectiveSettings, models, toast, workers } from '../state';
import { Icon } from '../ui/icons';
import { Thinker } from '../ui/thinker';
import { copyText, DiffView, Markdown } from '../ui/markdown';
import { Button, Card, Collapse, Empty, IconButton, Menu, MenuItem, Meter, Pill, QualityBadge, Sheet, StatusPill, Tabs, useConfirm } from '../ui/primitives';

export function useRunData(runId: string | null, live = true) {
  const events = useQuery<{ events: AgentEvent[]; seq: number }>(runId && live ? `runs/${runId}/events` : null, { orderBy: ['seq', 'asc'] });
  const tasks = useQuery<TaskNode>(runId ? `runs/${runId}/tasks` : null);
  const agents = useQuery<AgentInstance>(runId ? `runs/${runId}/agents` : null);
  const artifacts = useQuery<Artifact>(runId ? `runs/${runId}/artifacts` : null);
  const flat = useMemo(() => (events ?? []).flatMap((batch) => batch.events).sort((a, b) => a.seq - b.seq), [events]);
  return { events: flat, loading: events === undefined, tasks: tasks ?? [], agents: agents ?? [], artifacts: artifacts ?? [] };
}

const OP_LABEL: Record<FileOp, string> = { read: 'gelesen', create: 'erstellt', modify: 'geändert', delete: 'gelöscht', download: 'heruntergeladen', extract: 'extrahiert', save: 'gespeichert', check: 'geprüft', move: 'verschoben', copy: 'kopiert' };
const KIND_ICON: Record<string, string> = { status: 'info', message: 'chat', plan: 'tasks', task: 'check', tool: 'tool', file: 'file', checkpoint: 'history', subagent: 'agent', resource: 'gauge', error: 'alert', approval: 'shield', artifact: 'image', worker: 'cloud', model: 'brain', handoff: 'repeat', integration: 'link' };

function StatusIcon({ status }: { status: AgentEvent['status'] | ActivityGroup['status'] }) {
  if (status === 'started' || status === 'running') return <span class="ev-state running" aria-label="läuft"><span class="pulse" /></span>;
  if (status === 'error') return <span class="ev-state error"><Icon name="alert" size={13} /></span>;
  if (status === 'warning' || status === 'blocked') return <span class="ev-state warn"><Icon name="alert" size={13} /></span>;
  return <span class="ev-state ok"><Icon name="check" size={13} /></span>;
}

function EventRow({ event, agents, onOpenFile }: { event: AgentEvent; agents: Map<string, AgentInstance>; onOpenFile: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const hasDetail = Boolean(event.detail || event.file?.diff || (event.data && event.kind === 'tool' && event.data.args));
  const agent = event.agentId !== 'main' ? agents.get(event.agentId) : null;
  return (
    <li class={`ev ev-${event.kind} ev-${event.status}`}>
      <button type="button" class="ev-line" onClick={() => hasDetail && setOpen(!open)} aria-expanded={hasDetail ? open : undefined}>
        <StatusIcon status={event.status} />
        <Icon name={KIND_ICON[event.kind] ?? 'info'} size={14} class="ev-kind" />
        <span class="ev-title">{event.title}</span>
        {agent ? <span class="ev-agent">{agent.name}</span> : null}
        {event.durationMs != null ? <span class="ev-dur">{formatDuration(event.durationMs)}</span> : null}
        <time class="ev-time">{clock(event.at)}</time>
        {hasDetail ? <Icon name="down" size={14} class={`ev-chev ${open ? 'open' : ''}`} /> : null}
      </button>
      <Collapse open={open}>
        <div class="ev-detail">
          {event.file ? <div class="ev-file"><button type="button" class="link" onClick={() => onOpenFile(event.file!.path)}><Icon name="file" size={13} /> {event.file.path}</button><Pill>{OP_LABEL[event.file.op]}</Pill>{event.file.bytes != null ? <span class="muted">{formatBytes(event.file.bytes)}</span> : null}</div> : null}
          {event.file?.diff ? <DiffView diff={event.file.diff} /> : null}
          {event.kind === 'tool' && event.data?.args ? <pre class="ev-args">{JSON.stringify(event.data.args, null, 2)}</pre> : null}
          {event.detail ? <pre class="ev-output">{event.detail}</pre> : null}
        </div>
      </Collapse>
    </li>
  );
}

function GroupRow({ group, agents, onOpenFile, defaultOpen }: { group: ActivityGroup; agents: Map<string, AgentInstance>; onOpenFile: (path: string) => void; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const agent = group.agentId !== 'main' ? agents.get(group.agentId) : null;
  return (
    <li class={`group group-${group.status}`}>
      <button type="button" class="group-line" onClick={() => setOpen(!open)} aria-expanded={open}>
        <StatusIcon status={group.status} />
        <span class="group-summary">{group.summary}</span>
        {agent ? <span class="ev-agent">{agent.name}</span> : null}
        <span class="ev-dur">{formatDuration(group.durationMs)}</span>
        <Icon name="down" size={15} class={`ev-chev ${open ? 'open' : ''}`} />
      </button>
      <Collapse open={open}><ol class="group-events">{group.events.map((event) => <EventRow key={event.id} event={event} agents={agents} onOpenFile={onOpenFile} />)}</ol></Collapse>
    </li>
  );
}

/** Visuelles Zwischenergebnis (Screenshot, Rendering, Video) direkt in der Chronik. */
function VisualEvent({ event, artifact, agent }: { event: AgentEvent; artifact: Artifact | null; agent: AgentInstance | null }) {
  const [open, setOpen] = useState(false);
  return (
    <li class="ev-visual">
      {artifact ? <VisualPreview artifact={artifact} onOpen={() => setOpen(true)} /> : <div class="visual-skeleton" aria-label="Vorschau lädt" />}
      <div class="visual-caption"><Icon name={event.data?.kind === 'video' ? 'play' : 'image'} size={13} /><span class="clamp1">{event.title.replace(/^Ergebnis: /, '')}</span>{agent ? <span class="ev-agent">{agent.name}</span> : null}<time class="ev-time">{clock(event.at)}</time></div>
      {event.detail ? <small class="muted clamp1">{event.detail}</small> : null}
      {artifact ? <Sheet open={open} title={artifact.name} onClose={() => setOpen(false)} wide><ArtifactViewer artifact={artifact} /></Sheet> : null}
    </li>
  );
}

function VisualPreview({ artifact, onOpen }: { artifact: Artifact; onOpen: () => void }) {
  const { url, error } = useArtifactUrl(artifact);
  const [loaded, setLoaded] = useState(false);
  if (error) return <button type="button" class="visual-frame visual-missing" onClick={onOpen}><Icon name="lock" size={16} /><span>{error}</span></button>;
  return (
    <button type="button" class={`visual-frame ${loaded ? 'loaded' : ''}`} onClick={onOpen} aria-label={`${artifact.name} vergrößern`}>
      {url && artifact.kind === 'video' ? <video src={url} muted playsInline autoPlay loop onLoadedData={() => setLoaded(true)} /> : url ? <img src={url} alt={artifact.name} loading="lazy" decoding="async" onLoad={() => setLoaded(true)} /> : null}
    </button>
  );
}

/** Live-Aktivitätschronik: ausschließlich aus gespeicherten Ereignissen des Runners. */
export function Timeline({ events, agents, onOpenFile, limit = 40, agentId = null, artifacts = [] }: { events: AgentEvent[]; agents: AgentInstance[]; onOpenFile: (path: string) => void; limit?: number; agentId?: string | null; artifacts?: Artifact[] }) {
  const [showAll, setShowAll] = useState(false);
  const groups = useMemo(() => groupEvents(events.filter((event) => !(event.kind === 'message' && event.data?.final)), { agentId }), [events, agentId]);
  const agentMap = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const visible = showAll ? groups : groups.slice(-limit);
  if (!groups.length) return <p class="muted small">Noch keine Aktivität. Sobald ein Worker startet, erscheinen hier seine tatsächlichen Aktionen.</p>;
  return (
    <div class="timeline">
      {groups.length > visible.length ? <button type="button" class="link small" onClick={() => setShowAll(true)}>{groups.length - visible.length} frühere Aktivitäten anzeigen</button> : null}
      <ol>
        {visible.map((group, index) => group.kind === 'group'
          ? <GroupRow key={group.id} group={group} agents={agentMap} onOpenFile={onOpenFile} defaultOpen={index === visible.length - 1 && group.status === 'running'} />
          : isVisualEvent(group.events[0])
            ? <VisualEvent key={group.id} event={group.events[0]} artifact={artifacts.find((artifact) => artifact.id === group.events[0].data?.artifactId) ?? null} agent={group.agentId !== 'main' ? agentMap.get(group.agentId) ?? null : null} />
          : group.events[0].kind === 'message'
            ? <li key={group.id} class="ev-message"><Markdown text={group.events[0].detail ?? group.events[0].title} />{group.agentId !== 'main' ? <span class="ev-agent">{agentMap.get(group.agentId)?.name}</span> : null}</li>
            : <EventRow key={group.id} event={group.events[0]} agents={agentMap} onOpenFile={onOpenFile} />)}
      </ol>
    </div>
  );
}

function elapsed(run: Run, now: number) { return run.startedAt ? (run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt) : null; }

export function RunControls({ run, now, onOpenWorkspace, data }: { run: Run; compact?: boolean; now?: number; onOpenWorkspace?: () => void; data?: ReturnType<typeof useRunData> }) {
  const { ask, dialog } = useConfirm();
  const at = now ?? Date.now();
  const active = ['running', 'waiting', 'ready', 'pending'].includes(run.status);
  // Lease abgelaufen: der Worker hat sich ohne Abmeldung beendet (Absturz, Sitzungsende) – Recovery anbieten.
  const stale = run.status === 'running' && (!run.lease || Date.parse(run.lease.expiresAt) < at);
  const starting = workerStarting(run, at);
  const failedDispatch = ['failed', 'not-found', 'error'].includes(dispatches.value[run.id]?.state ?? '');
  const primary = stale ? 'Neuen Worker starten'
    : run.pendingApproval || starting || failedDispatch ? null
    : ['paused', 'failed', 'cancelled'].includes(run.status) || (run.status === 'waiting' && !run.nextWakeAt) ? 'Fortsetzen'
    : run.status === 'ready' ? 'Worker starten' : null;
  const canPause = !stale && (run.status === 'running' || (run.status === 'ready' && run.lease));
  return (
    <div class="run-controls">
      {primary ? <Button size="sm" variant="primary" icon="play" onClick={() => void resumeRun(run)}>{primary}</Button> : null}
      {onOpenWorkspace ? <IconButton icon="panel" label="Arbeitsbereich öffnen" class="run-icon-btn" onClick={onOpenWorkspace} /> : null}
      <Menu label="Weitere Aktionen" placement="bottom-end" trigger={({ toggle }) => <IconButton icon="more" label="Weitere Aktionen" class="run-icon-btn" onClick={toggle} />}>
        {(close) => (
          <>
            {canPause ? <MenuItem icon="pause" disabled={run.control?.pauseRequested} onSelect={() => { close(); void pauseRun(run); }}>{run.control?.pauseRequested ? 'Pausiert gleich …' : 'Pausieren'}</MenuItem> : null}
            {run.status === 'waiting' && run.nextWakeAt ? <MenuItem icon="play" onSelect={() => { close(); void resumeRun(run); }}>Jetzt erneut versuchen</MenuItem> : null}
            {data ? <MenuItem icon="copy" onSelect={() => { close(); void copyRunTranscript(run, data); }}>Verlauf kopieren</MenuItem> : null}
            {active ? <MenuItem icon="stop" danger onSelect={async () => { close(); if (await ask('Auftrag abbrechen?', 'Der bisherige Stand (Dateien, Checkpoints, Ergebnisse) bleibt erhalten.', 'Abbrechen', true)) await cancelRun(run); }}>Auftrag abbrechen</MenuItem> : null}
          </>
        )}
      </Menu>
      {dialog}
    </div>
  );
}

/** Sichtbare Rückmeldung zum angeforderten Cloud-Worker (GitHub Actions) und zu Worker-Abstürzen. */
export function WorkerNotice({ run, now }: { run: Run; now: number }) {
  const dispatch = dispatches.value[run.id];
  const leased = Boolean(run.lease && Date.parse(run.lease.expiresAt) > now);
  if (leased && run.status === 'running') return null;
  const link = dispatch?.url ?? run.workerError?.runUrl ?? null;
  const open = link ? <a href={link} target="_blank" rel="noopener noreferrer">Log bei GitHub öffnen</a> : null;
  if (dispatch && !['picked-up', 'finished'].includes(dispatch.state)) {
    const span = Math.max(0, now - dispatch.since);
    const waited = span < 2000 ? 'gerade eben' : formatDuration(span);
    const bad = ['failed', 'not-found', 'error'].includes(dispatch.state);
    if (!bad) {
      const title = { requested: 'Cloud-Worker wird angefordert', queued: 'Wartet auf einen freien GitHub-Runner', in_progress: 'Cloud-Worker startet' }[dispatch.state as 'requested' | 'queued' | 'in_progress'] ?? 'Cloud-Worker startet';
      const sub = dispatch.state === 'in_progress' ? 'übernimmt den Auftrag gleich' : 'der Auftrag ist gesichert';
      return <LiveBanner icon="cloud" title={title} sub={`${waited} · ${sub}${dispatch.detail ? ` · ${dispatch.detail}` : ''}`} link={link} />;
    }
    const text = { failed: dispatch.detail ?? 'Worker ist fehlgeschlagen.', 'not-found': dispatch.detail ?? 'Kein Worker-Lauf gefunden.', error: `Worker konnte nicht angefordert werden: ${dispatch.detail ?? ''}` }[dispatch.state as 'failed' | 'not-found' | 'error'];
    return <div class="run-note worker-note error" role="status"><Icon name="alert" size={15} /> <span>{text} {open}</span><Button size="sm" variant="ghost" icon="play" onClick={() => void resumeRun(run)}>Erneut versuchen</Button></div>;
  }
  // Ohne Dispatch-Info (z. B. nach Neuladen): frisch angelegter oder fortgesetzter Auftrag wird automatisch übernommen.
  if (workerStarting(run, now)) return <LiveBanner icon="cloud" title="Cloud-Worker wird gestartet" sub="der Auftrag ist gesichert und wird automatisch übernommen" link={null} />;
  if (run.workerError && !leased && !isTerminalStatus(run.status)) return <div class="run-note worker-note error" role="status"><Icon name="alert" size={15} /> <span>Letzter Worker-Start ist fehlgeschlagen ({relTime(run.workerError.at, now)}): {run.workerError.message} {open}</span></div>;
  if (dispatch?.state === 'finished' && run.status === 'ready' && !leased) return <div class="run-note worker-note error" role="status"><Icon name="alert" size={15} /> <span>Der Worker-Lauf ist beendet, hat den Auftrag aber nicht übernommen. {open}</span></div>;
  return null;
}
const isTerminalStatus = (status: Run['status']) => ['completed', 'cancelled'].includes(status);

/** Läuft gerade ein automatischer Worker-Start? Dann braucht es keinen „Worker starten“-Knopf. */
export function workerStarting(run: Run, now: number) {
  const dispatch = dispatches.value[run.id];
  if (dispatch) return ['requested', 'queued', 'in_progress'].includes(dispatch.state);
  const leased = Boolean(run.lease && Date.parse(run.lease.expiresAt) > now);
  return run.status === 'ready' && !leased && !run.workerError && now - Date.parse(run.updatedAt) < 4 * 60_000;
}

/** Hervorgehobene, laufende Statusmeldung mit dezentem Lichtlauf (zeigt: hier passiert gerade etwas). */
export function LiveBanner({ icon, title, sub, link }: { icon: string; title: string; sub?: string | null; link?: string | null }) {
  return (
    <div class="live-banner shimmer" role="status">
      <span class="live-banner-icon" aria-hidden="true"><Icon name={icon} size={16} /></span>
      <span class="live-banner-text"><strong>{title}</strong>{sub ? <small>{sub}</small> : null}</span>
      {link ? <a class="live-banner-link" href={link} target="_blank" rel="noopener noreferrer" aria-label="Log bei GitHub öffnen" title="Log bei GitHub öffnen">Log</a> : null}
    </div>
  );
}

/** Was der Worker gerade tatsächlich tut: laufende Werkzeuge und Aktivitäten der Agenten (keine erfundenen Texte). */
function liveStatuses(run: Run, events: AgentEvent[], agents: AgentInstance[]): string[] {
  const finished = new Set(events.filter((event) => event.callId && event.status !== 'started').map((event) => event.callId));
  const running = events.filter((event) => event.status === 'started' && !(event.callId && finished.has(event.callId))).slice(-3).map((event) => event.title);
  const agentLines = agents.filter((agent) => agent.parentId && agent.status === 'running' && agent.currentActivity).slice(0, 3).map((agent) => `${agent.name}: ${agent.currentActivity}`);
  return [...new Set([...running.reverse(), ...agentLines, run.currentActivity ?? ''].filter(Boolean))].slice(0, 5);
}

// ───────────── Agentenverlauf im Chat (Prosa + Schrittgruppen + Aufgabenliste) ─────────────

/** +/− Zeilen eines Unified Diffs. */
export function diffStat(events: AgentEvent[]) {
  let added = 0; let removed = 0;
  for (const event of events) for (const line of (event.file?.diff ?? '').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
  }
  return { added, removed };
}

type ThreadItem = { kind: 'prose'; event: AgentEvent } | { kind: 'steps'; group: ActivityGroup } | { kind: 'notice'; event: AgentEvent } | { kind: 'visual'; event: AgentEvent };
const PROSE_SOURCES = new Set(['agent', 'narrator']);
const BOOKKEEPING_TOOLS = new Set(['plan_tasks', 'start_task', 'complete_task', 'report_status', 'save_note', 'discover_tools']);

/** Verdichtet die Ereignisse zu einem ruhigen Verlauf: was der Agent sagt, dazwischen gebündelte Arbeitsschritte. */
export function threadItems(events: AgentEvent[]): ThreadItem[] {
  const relevant = events.filter((event) => {
    // Planungswerkzeuge erscheinen als Aufgabenliste bzw. Prosa – nicht zusätzlich als Arbeitsschritt.
    if (event.kind === 'tool' && event.tool && BOOKKEEPING_TOOLS.has(event.tool) && event.status !== 'error') return false;
    if (event.kind === 'message') return !event.data?.final;
    if (event.kind === 'status') return PROSE_SOURCES.has(String(event.data?.source ?? '')) || event.status === 'error' || event.status === 'warning';
    if (event.kind === 'model') return event.status === 'error' || event.status === 'warning' || event.status === 'blocked';
    return !['worker', 'plan', 'checkpoint', 'resource', 'task'].includes(event.kind) || event.status === 'error';
  });
  return groupEvents(relevant).map((group): ThreadItem => {
    const first = group.events[0];
    if (group.kind === 'single' && (first.kind === 'message' || (first.kind === 'status' && PROSE_SOURCES.has(String(first.data?.source ?? ''))))) return { kind: 'prose', event: first };
    if (group.kind === 'single' && isVisualEvent(first)) return { kind: 'visual', event: first };
    if (['tool', 'file', 'integration', 'artifact'].includes(first.kind)) return { kind: 'steps', group };
    return { kind: 'notice', event: first };
  });
}

function StepGroup({ group, agents, onOpenFile, live }: { group: ActivityGroup; agents: Map<string, AgentInstance>; onOpenFile: (path: string) => void; live: boolean }) {
  const [open, setOpen] = useState(false);
  const stat = diffStat(group.events);
  const agent = group.agentId !== 'main' ? agents.get(group.agentId) : null;
  return (
    <div class={`step-group s-${group.status}`}>
      <button type="button" class="step-line" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span class="step-icon" aria-hidden="true">{group.status === 'running' && live ? <span class="step-spin" /> : <Icon name={group.status === 'error' ? 'alert' : group.events.some((event) => event.kind === 'file' && event.file?.op !== 'read') ? 'file' : 'code'} size={14} />}</span>
        <span class="step-summary">{group.summary}</span>
        {agent ? <span class="ev-agent">{agent.name}</span> : null}
        {stat.added || stat.removed ? <span class="step-stat">{stat.added ? <b class="add">+{stat.added}</b> : null}{stat.removed ? <b class="del">−{stat.removed}</b> : null}</span> : null}
        <Icon name="chevron" size={14} class={`step-chev ${open ? 'open' : ''}`} />
      </button>
      <Collapse open={open}><ol class="group-events">{group.events.map((event) => <EventRow key={event.id} event={event} agents={agents} onOpenFile={onOpenFile} />)}</ol></Collapse>
    </div>
  );
}

export function AgentThread({ run, data, onOpenFile }: { run: Run; data: ReturnType<typeof useRunData>; onOpenFile: (path: string) => void }) {
  const now = useNow();
  const items = useMemo(() => threadItems(data.events), [data.events]);
  const agents = useMemo(() => new Map(data.agents.map((agent) => [agent.id, agent])), [data.agents]);
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(-24);
  const live = run.status === 'running' && Boolean(run.lease && Date.parse(run.lease.expiresAt) > now);
  const tasks = data.tasks.filter((task) => task.parentId !== null);
  const runningTool = [...data.events].reverse().find((event) => event.status === 'started' && event.callId && !data.events.some((other) => other.callId === event.callId && other.status !== 'started'));
  const time = elapsed(run, now);
  if (!items.length && !tasks.length && !live) return null;
  return (
    <div class="thread">
      {tasks.length ? <TaskChecklist tasks={tasks} /> : null}
      {items.length > shown.length ? <button type="button" class="link small thread-more" onClick={() => setAll(true)}>{items.length - shown.length} frühere Schritte anzeigen</button> : null}
      {shown.map((item, index) => {
        if (item.kind === 'prose') return <div key={item.event.id} class="thread-prose"><Markdown text={item.event.detail ?? item.event.title} /></div>;
        if (item.kind === 'steps') return <StepGroup key={item.group.id} group={item.group} agents={agents} onOpenFile={onOpenFile} live={live && index === shown.length - 1} />;
        if (item.kind === 'visual') return <ol key={item.event.id} class="thread-visual"><VisualEvent event={item.event} artifact={data.artifacts.find((artifact) => artifact.id === item.event.data?.artifactId) ?? null} agent={item.event.agentId !== 'main' ? agents.get(item.event.agentId) ?? null : null} /></ol>;
        return <div key={item.event.id} class={`thread-notice n-${item.event.status}`}><Icon name={item.event.status === 'error' ? 'alert' : item.event.kind === 'handoff' || item.event.kind === 'model' ? 'repeat' : item.event.kind === 'subagent' ? 'agent' : 'info'} size={13} /><span>{item.event.title}</span></div>;
      })}
      {live ? <div class="thread-running"><span class="thread-dots" aria-hidden="true"><i /><i /><i /></span><span>Wird ausgeführt: {runningTool ? runningTool.title : run.currentActivity ?? 'denkt nach'}</span>{time != null ? <span class="muted">{formatDuration(time)}</span> : null}</div> : null}
    </div>
  );
}

/** Kompakte Auftragskarte direkt im Chat. */
export function RunCard({ run, onOpenWorkspace, onOpenFile }: { run: Run; onOpenWorkspace: () => void; onOpenFile: (path: string) => void }) {
  const now = useNow();
  // Laufende Aufträge offen, abgeschlossene kompakt – weniger Scrollen im Chat.
  const [expanded, setExpanded] = useState(() => !['completed', 'cancelled'].includes(run.status));
  // Eingeklappte, beendete Aufträge brauchen keine Live-Abfragen (spart Rechenzeit und Firestore-Lesevorgänge).
  const settled = ['completed', 'cancelled', 'failed'].includes(run.status);
  const data = useRunData(expanded || !settled ? run.id : null);
  const progress = progressOf(data.tasks, data.tasks.find((task) => task.parentId === null)?.id ?? null);
  const subagents = data.agents.filter((agent) => agent.parentId);
  const images = data.artifacts.filter((artifact) => artifact.kind === 'image').slice(-4);
  const time = elapsed(run, now);
  const starting = workerStarting(run, now);
  const started = Boolean(run.startedAt) || data.events.length > 0;
  return (
    <article class={`run-card run-${run.status}`} aria-live="polite">
      <header class="run-head">
        <button type="button" class="run-head-main" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          <span class={`run-orb ${run.status}`} aria-hidden="true" />
          <span class="run-title"><strong>{starting ? run.title : run.currentActivity || run.title}</strong><small>{starting ? <span>Agentenauftrag</span> : <StatusPill status={run.status} />}{run.validation && run.validation.verdict !== 'unverifiable' ? <span class={`verify-badge v-${run.validation.verdict}`} title={run.validation.checks.map((check) => `${check.status === 'passed' ? '✓' : check.status === 'failed' ? '✗' : '–'} ${check.label}`).join('\n')}><Icon name={run.validation.verdict === 'verified' ? 'check' : 'alert'} size={12} />{run.validation.verdict === 'verified' ? 'Geprüft' : 'Prüfung'} {run.validation.checks.filter((check) => check.status === 'passed').length}/{run.validation.checks.length}</span> : null}{progress.total ? <span>{progress.done}/{progress.total} Aufgaben</span> : null}{subagents.length ? <span>{subagents.length} Subagents</span> : null}{time != null ? <span>{formatDuration(time)}</span> : null}{run.checkpointSeq ? <span>Checkpoint #{run.checkpointSeq}</span> : null}</small></span>
          <Icon name="down" size={16} class={`ev-chev ${expanded ? 'open' : ''}`} />
        </button>
        <div class="run-head-actions"><RunControls run={run} compact now={now} onOpenWorkspace={onOpenWorkspace} data={data} /></div>
      </header>
      {progress.ratio != null ? <Meter ratio={progress.ratio} tone="ok" label="Aufgabenfortschritt" /> : null}
      {!expanded && run.status === 'running' && run.lease && Date.parse(run.lease.expiresAt) > now ? <Thinker size="sm" class="run-thinker" statuses={liveStatuses(run, data.events, data.agents)} meta={time != null ? formatDuration(time) : null} /> : null}
      {run.pendingApproval ? (
        <div class="approval">
          <Icon name="shield" size={18} />
          <div><strong>Freigabe erforderlich</strong><p>{run.pendingApproval.reason}</p><pre>{JSON.stringify(run.pendingApproval.args, null, 2).slice(0, 1200)}</pre></div>
          <div class="approval-actions"><Button size="sm" variant="primary" icon="check" onClick={() => void answerApproval(run, 'approved')}>Erlauben</Button><Button size="sm" onClick={() => void answerApproval(run, 'denied')}>Ablehnen</Button></div>
        </div>
      ) : null}
      <ModelSwitchCard run={run} />
      {run.status === 'running' && (!run.lease || Date.parse(run.lease.expiresAt) < now) ? <div class="run-note error"><Icon name="alert" size={15} /> Der Worker meldet sich nicht mehr (Lease seit {relTime(run.lease?.expiresAt ?? run.updatedAt, now)} abgelaufen). Der Stand ist bis zum letzten Checkpoint gesichert – ein neuer Worker setzt dort fort.</div> : null}
      <WorkerNotice run={run} now={now} />
      {run.waitingReason && !run.pendingApproval && !starting && ['waiting', 'paused', 'ready'].includes(run.status) ? (run.status === 'waiting' && run.nextWakeAt ? <LiveBanner icon="clock" title={`Geht ${relTime(run.nextWakeAt, now)} automatisch weiter`} sub={run.waitingReason} /> : <div class="run-note"><Icon name="info" size={15} /> {run.waitingReason}</div>) : null}
      {run.error && run.status === 'failed' ? <div class="run-note error"><Icon name="alert" size={15} /> {run.error}</div> : null}
      {started ? (
        <Collapse open={expanded}>
          {run.status !== 'failed' || run.repo ? <SteerBox run={run} /> : null}
          <AgentThread run={run} data={data} onOpenFile={onOpenFile} />
        </Collapse>
      ) : null}
      {!expanded && images.length ? <div class="run-thumbs">{images.map((artifact) => <ArtifactThumb key={artifact.id} artifact={artifact} onOpen={onOpenWorkspace} />)}</div> : null}
    </article>
  );
}

// ───────────── Ergebnisse ─────────────

const objectUrls = new Map<string, Promise<string>>();
export function artifactUrl(artifact: Artifact): Promise<string> | string | null {
  if (artifact.storage.type === 'inline') {
    if (artifact.storage.base64) return `data:${artifact.mime};base64,${artifact.storage.base64}`;
    return URL.createObjectURL(new Blob([artifact.storage.text ?? ''], { type: artifact.mime }));
  }
  if (artifact.storage.type === 'url') return artifact.storage.url.startsWith('local://') ? null : artifact.storage.url;
  const storage = artifact.storage;
  if (!objectUrls.has(artifact.id)) {
    const client = githubClient();
    if (!client) return null;
    objectUrls.set(artifact.id, client.rawFile(storage.owner, storage.repo, storage.path, storage.branch).then((blob) => URL.createObjectURL(new Blob([blob], { type: artifact.mime }))));
  }
  return objectUrls.get(artifact.id)!;
}

function useArtifactUrl(artifact: Artifact) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const value = artifactUrl(artifact);
    if (typeof value === 'string') setUrl(value);
    else if (value) value.then(setUrl, (err) => setError(String(err?.message ?? err)));
    else setError(artifact.storage.type === 'url' ? 'Nur auf dem lokalen Worker gespeichert.' : 'Tresor entsperren, um Dateien aus GitHub zu laden.');
  }, [artifact.id]);
  return { url, error };
}

export function ArtifactThumb({ artifact, onOpen }: { artifact: Artifact; onOpen?: () => void }) {
  const { url } = useArtifactUrl(artifact);
  return <button type="button" class="thumb" onClick={onOpen} title={artifact.name}>{url && artifact.kind === 'image' ? <img src={url} alt={artifact.name} loading="lazy" /> : <Icon name={artifact.kind === 'image' ? 'image' : 'file'} size={22} />}<span>{artifact.name}</span></button>;
}

export function ArtifactViewer({ artifact }: { artifact: Artifact }) {
  const { url, error } = useArtifactUrl(artifact);
  const [text, setText] = useState<string | null>(artifact.storage.type === 'inline' ? artifact.storage.text ?? null : null);
  useEffect(() => { if (!text && url && /^(text\/|application\/json)/.test(artifact.mime)) void fetch(url).then((response) => response.text()).then(setText).catch(() => undefined); }, [url]);
  return (
    <div class="artifact-viewer">
      <div class="artifact-meta"><Pill>{artifact.kind}</Pill><span>{formatBytes(artifact.bytes)}</span><span>{relTime(artifact.createdAt)}</span>{artifact.storage.type === 'github' ? <span class="muted">Branch {artifact.storage.branch}</span> : null}{url ? <a class="btn btn-secondary btn-sm" href={url} download={artifact.name}><Icon name="download" size={15} /><span>Herunterladen</span></a> : null}</div>
      {artifact.description ? <p class="muted small">{artifact.description}</p> : null}
      {error ? <p class="run-note"><Icon name="info" size={15} /> {error}</p> : null}
      {url && artifact.kind === 'image' ? <img class="artifact-image" src={url} alt={artifact.name} /> : null}
      {url && artifact.kind === 'video' ? <video class="artifact-image" src={url} controls playsInline /> : null}
      {url && artifact.kind === 'pdf' ? <iframe class="artifact-frame" src={url} title={artifact.name} /> : null}
      {url && artifact.kind === 'web' ? <iframe class="artifact-frame" src={url} title={artifact.name} sandbox="" /> : null}
      {text != null && artifact.mime === 'text/markdown' ? <Markdown text={text} /> : null}
      {text != null && artifact.mime !== 'text/markdown' && artifact.kind !== 'web' ? <pre class="ev-output">{text.slice(0, 200_000)}</pre> : null}
    </div>
  );
}

export function Gallery({ artifacts }: { artifacts: Artifact[] }) {
  const [open, setOpen] = useState<Artifact | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  if (!artifacts.length) return <Empty icon="image" title="Noch keine Ergebnisse">Screenshots, Renderings, Dokumente und Build-Ergebnisse erscheinen hier, sobald ein Werkzeug sie tatsächlich erzeugt.</Empty>;
  const sorted = [...artifacts].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const selected = sorted.filter((artifact) => compare.includes(artifact.id));
  return (
    <div>
      <div class="gallery">{sorted.map((artifact) => (
        <div key={artifact.id} class="gallery-item">
          <ArtifactThumb artifact={artifact} onOpen={() => setOpen(artifact)} />
          {artifact.kind === 'image' ? <label class="compare-check"><input type="checkbox" checked={compare.includes(artifact.id)} onChange={(event) => setCompare((event.target as HTMLInputElement).checked ? [...compare, artifact.id].slice(-2) : compare.filter((id) => id !== artifact.id))} /> vergleichen</label> : null}
        </div>
      ))}</div>
      <Sheet open={Boolean(open)} title={open?.name ?? ''} onClose={() => setOpen(null)} wide>{open ? <ArtifactViewer artifact={open} /> : null}</Sheet>
      <Sheet open={selected.length === 2} title="Vergleich" onClose={() => setCompare([])} wide><div class="compare">{selected.map((artifact) => <div key={artifact.id}><strong>{artifact.name}</strong><ArtifactViewer artifact={artifact} /></div>)}</div></Sheet>
    </div>
  );
}

// ───────────── Aufgaben, Agenten, Dateien, Checkpoints ─────────────

function TaskTree({ nodes, depth = 0, agents }: { nodes: TaskTreeNode[]; depth?: number; agents: Map<string, AgentInstance> }) {
  return (
    <ul class={`tree depth-${depth}`}>
      {nodes.map((node) => <TaskItem key={node.task.id} node={node} depth={depth} agents={agents} />)}
    </ul>
  );
}
function TaskItem({ node, depth, agents }: { node: TaskTreeNode; depth: number; agents: Map<string, AgentInstance> }) {
  const [open, setOpen] = useState(false);
  const task = node.task;
  const progress = node.children.length ? progressOf([...flatten(node)], task.id) : null;
  return (
    <li class={`tree-item status-${task.status}`}>
      <button type="button" class="tree-line" onClick={() => setOpen(!open)} aria-expanded={open}>
        <StatusPill status={task.status} />
        <span class="tree-title">{task.title}</span>
        {task.prepared && !task.prepared.reviewed && task.status !== 'completed' ? <span class="pill prep-pill" title={`Von ${task.prepared.by} ohne Werkzeuge vorbereitet – wird von einem Modell mit Werkzeugen geprüft (${task.prepared.file})`}>vorbereitet · ungeprüft</span> : null}
        {progress?.total ? <span class="muted small">{progress.done}/{progress.total}</span> : null}
        <span class="muted small">P{task.priority}</span>
        <Icon name="down" size={14} class={`ev-chev ${open ? 'open' : ''}`} />
      </button>
      <Collapse open={open}>
        {task.prepared ? <p class="run-note small"><Icon name="info" size={13} /> {task.prepared.kind === 'analysis' ? 'Analyse' : 'Umsetzungsentwurf'} von {task.prepared.by} (ohne Werkzeuge){task.prepared.reviewed ? ', geprüft' : ', noch ungeprüft'}: {task.prepared.summary.slice(0, 280)}</p> : null}
        <dl class="tree-detail">
          {task.description ? <><dt>Beschreibung</dt><dd>{task.description}</dd></> : null}
          <dt>Agent</dt><dd>{task.agentId ? agents.get(task.agentId)?.name ?? task.agentId : '–'}</dd>
          <dt>Werkzeuge</dt><dd>{task.tools.length ? task.tools.map(toolLabel).join(', ') : task.requiredTools.length ? `geplant: ${task.requiredTools.join(', ')}` : '–'}</dd>
          <dt>Abhängigkeiten</dt><dd>{task.dependsOn.length ? task.dependsOn.join(', ') : 'keine'}</dd>
          <dt>Start / Ende</dt><dd>{task.startedAt ? clock(task.startedAt) : '–'} / {task.endedAt ? clock(task.endedAt) : '–'}</dd>
          {task.validation.length ? <><dt>Validierung</dt><dd>{task.validation.join(' · ')}</dd></> : null}
          {task.result ? <><dt>Ergebnis</dt><dd><Markdown text={task.result} /></dd></> : null}
          {task.error ? <><dt>Fehler</dt><dd class="text-red">{task.error}</dd></> : null}
          {task.log.length ? <><dt>Verlauf</dt><dd>{task.log.slice(-6).map((entry) => <div key={entry.at + entry.text} class="small muted">{clock(entry.at)} · {entry.text}</div>)}</dd></> : null}
        </dl>
      </Collapse>
      {node.children.length ? <TaskTree nodes={node.children} depth={depth + 1} agents={agents} /> : null}
    </li>
  );
}
function* flatten(node: TaskTreeNode): Generator<TaskNode> { yield node.task; for (const child of node.children) yield* flatten(child); }

export function TasksPanel({ tasks, agents }: { tasks: TaskNode[]; agents: AgentInstance[] }) {
  const [filter, setFilter] = useState<'all' | 'open' | 'done' | 'failed'>('all');
  const filtered = tasks.filter((task) => filter === 'all' || (filter === 'open' ? !['completed', 'cancelled', 'failed'].includes(task.status) : filter === 'done' ? task.status === 'completed' : task.status === 'failed') || task.parentId === null);
  if (!tasks.length) return <Empty icon="tasks" title="Noch kein Aufgabenbaum">Der Agent zerlegt komplexe Aufträge mit plan_tasks in Teilaufgaben – sie erscheinen hier live.</Empty>;
  return <div><Tabs compact value={filter} onChange={setFilter} tabs={[{ id: 'all', label: 'Alle', count: tasks.length }, { id: 'open', label: 'Offen' }, { id: 'done', label: 'Erledigt' }, { id: 'failed', label: 'Fehler' }]} /><TaskTree nodes={buildTree(filtered)} agents={new Map(agents.map((agent) => [agent.id, agent]))} /></div>;
}

const ROLE_ICON: Record<string, string> = { main: 'logo', research: 'search', coding: 'code', architecture: 'map', testing: 'bug', design: 'image', asset: 'layers', documentation: 'file', qa: 'shield' };
export function AgentsPanel({ agents, events, tasks, onOpenFile }: { agents: AgentInstance[]; events: AgentEvent[]; tasks: TaskNode[]; onOpenFile: (path: string) => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  if (!agents.length) return <Empty icon="agent" title="Noch keine Agenteninstanzen">Subagents erscheinen nur, wenn der Hauptagent tatsächlich eigenständige Instanzen startet.</Empty>;
  const sorted = [...agents].sort((a, b) => (a.parentId ? 1 : 0) - (b.parentId ? 1 : 0) || a.startedAt.localeCompare(b.startedAt));
  return (
    <div class="agent-grid">
      {sorted.map((agent) => (
        <article key={agent.id} class={`agent-card agent-${agent.status}`}>
          <header><span class="agent-icon"><Icon name={ROLE_ICON[agent.role] ?? 'agent'} size={17} /></span><div><strong>{agent.name}</strong><small>{agent.parentId ? `Subagent · ${agent.role}` : 'Hauptagent'}</small></div><Pill tone={agent.status === 'completed' ? 'green' : agent.status === 'failed' ? 'red' : agent.status === 'running' ? 'blue' : 'neutral'} dot>{({ initializing: 'Startet', running: 'Läuft', waiting: 'Wartet', completed: 'Fertig', failed: 'Fehler', cancelled: 'Abgebrochen' } as const)[agent.status]}</Pill></header>
          <dl>
            <dt>Aufgabe</dt><dd>{agent.taskId ? tasks.find((task) => task.id === agent.taskId)?.title ?? agent.taskId : '–'}</dd>
            <dt>Modell</dt><dd>{agent.model ? `${agent.model} · ${agent.providerId}` : '–'}</dd>
            <dt>Aktivität</dt><dd>{agent.currentActivity ?? '–'}</dd>
            <dt>Dateien</dt><dd>{agent.files.length ? agent.files.slice(0, 6).map((file) => <button type="button" key={file} class="chip" onClick={() => onOpenFile(file)}>{file}</button>) : '–'}{agent.files.length > 6 ? <span class="muted small"> +{agent.files.length - 6}</span> : null}</dd>
            {agent.result ? <><dt>Ergebnis</dt><dd class="clamp">{agent.result}</dd></> : null}
            {agent.error ? <><dt>Fehler</dt><dd class="text-red">{agent.error}</dd></> : null}
          </dl>
          <Button size="sm" variant="ghost" onClick={() => setSelected(selected === agent.id ? null : agent.id)}>{selected === agent.id ? 'Aktivität ausblenden' : 'Aktivität anzeigen'}</Button>
          <Collapse open={selected === agent.id}><Timeline events={events} agents={agents} onOpenFile={onOpenFile} agentId={agent.id} /></Collapse>
        </article>
      ))}
    </div>
  );
}

export function FilesPanel({ events, onOpenFile }: { events: AgentEvent[]; onOpenFile: (path: string) => void }) {
  const files = useMemo(() => fileActivity(events), [events]);
  const [filter, setFilter] = useState<'all' | 'changed' | 'read'>('all');
  if (!files.length) return <Empty icon="file" title="Noch keine Dateiaktivität">Gelesene, erstellte und geänderte Dateien erscheinen hier mit Diff.</Empty>;
  const visible = files.filter((entry) => filter === 'all' || (filter === 'read' ? entry.ops.includes('read') : entry.ops.some((op) => op !== 'read' && op !== 'check')));
  return (
    <div>
      <Tabs compact value={filter} onChange={setFilter} tabs={[{ id: 'all', label: 'Alle', count: files.length }, { id: 'changed', label: 'Geändert' }, { id: 'read', label: 'Gelesen' }]} />
      <ul class="file-list">{visible.map((entry) => (
        <li key={entry.path}><button type="button" class="file-row" onClick={() => onOpenFile(entry.path)}><Icon name="file" size={15} /><span class="file-path">{entry.path}</span><span class="file-ops">{entry.ops.map((op) => <Pill key={op} tone={op === 'delete' ? 'red' : op === 'create' ? 'green' : op === 'modify' ? 'blue' : 'neutral'}>{OP_LABEL[op]}</Pill>)}</span><time class="muted small">{clock(entry.last.at)}</time></button></li>
      ))}</ul>
    </div>
  );
}

export function FileDetail({ path, events, artifacts, run }: { path: string; events: AgentEvent[]; artifacts: Artifact[]; run: Run | null }) {
  const entries = events.filter((event) => event.file?.path === path).sort((a, b) => b.seq - a.seq);
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const artifact = artifacts.find((item) => entries.some((event) => event.file?.artifactId === item.id));
  useEffect(() => {
    const repo = run?.repo; const client = githubClient();
    if (!repo?.name || !repo.owner || !client) { setError(repo?.name ? 'Tresor entsperren, um den aktuellen Dateiinhalt aus GitHub zu laden.' : 'Kein Repository verknüpft.'); return; }
    void client.getFile(repo.owner, repo.name, path, repo.workBranch).then((file) => setContent(file ? file.content : null), (err) => setError(String(err.message)));
  }, [path, run?.id]);
  return (
    <div class="file-detail">
      <div class="file-detail-head"><code>{path}</code>{run?.repo?.name ? <span class="muted small">Branch {run.repo.workBranch}</span> : null}</div>
      {artifact ? <ArtifactViewer artifact={artifact} /> : null}
      <h3>Verlauf</h3>
      <ol class="file-history">{entries.map((event) => (
        <li key={event.id}><div><Pill>{event.file ? OP_LABEL[event.file.op] : event.kind}</Pill> <time class="muted small">{clock(event.at)}</time> <span class="muted small">{event.agentId}{event.taskId ? ` · ${event.taskId}` : ''}</span></div>{event.file?.diff ? <DiffView diff={event.file.diff} /> : null}</li>
      ))}</ol>
      <h3>Aktueller Inhalt</h3>
      {content != null ? (path.endsWith('.md') ? <Markdown text={content} /> : <pre class="ev-output">{content.slice(0, 200_000)}</pre>) : <p class="muted small">{error ?? 'Lädt…'}</p>}
    </div>
  );
}

export function CheckpointsPanel({ runId }: { runId: string }) {
  const checkpoints = useQuery<Checkpoint>(`runs/${runId}/checkpoints`, { orderBy: ['seq', 'desc'], limit: 30 });
  if (!checkpoints) return <p class="muted">Lädt…</p>;
  if (!checkpoints.length) return <Empty icon="history" title="Noch kein Checkpoint">Checkpoints entstehen nach jeder abgeschlossenen Aufgabe, regelmäßig während der Arbeit und vor jeder Unterbrechung.</Empty>;
  return (
    <ol class="checkpoints">
      {checkpoints.map((cp) => (
        <li key={cp.seq}>
          <div class="cp-head"><strong>#{cp.seq}</strong><span>{cp.reason}</span><time class="muted small">{new Date(cp.at).toLocaleString('de-DE')}</time></div>
          <div class="cp-meta">
            <span>{cp.completedTaskIds.length} erledigt · {cp.pendingTaskIds.length} offen</span>
            <span>{cp.files.length} Dateien (SHA-256)</span>
            {cp.git?.commit ? <span><Icon name="git" size={13} /> {cp.git.commit.slice(0, 7)} {cp.git.pushed ? '· gepusht' : '· nur lokal'}</span> : null}
            {cp.model ? <span>{cp.model.model}</span> : null}
            <span class="muted">Integrität {cp.integrity.slice(0, 10)}…</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Token-Analyse eines Auftrags: gemeldete Werte (Anbieter), gemessene Request-Bytes, geschätzte Aufschlüsselung. */
function TokenAnalysis({ run, events }: { run: Run; events: AgentEvent[] }) {
  const t = run.tokenStats ?? {};
  const calls = events.filter((event) => event.kind === 'model' && event.status === 'ok' && event.data?.tokens).slice(-30).reverse();
  const saved = (t.savedTools ?? 0) + (t.savedContext ?? 0);
  const estimated = t.estimatedInput ?? 0;
  const parts = [{ key: 'system', label: 'System', value: t.system ?? 0 }, { key: 'tools', label: 'Werkzeugschemata', value: t.toolSchemas ?? 0 }, { key: 'context', label: 'Verlauf & Ergebnisse', value: t.context ?? 0 }];
  const total = parts.reduce((sum, part) => sum + part.value, 0) || 1;
  if (!run.stats.modelCalls) return <p class="muted small">Noch keine Modellaufrufe.</p>;
  return (
    <section class="token-analysis" aria-label="Token-Analyse">
      <div class="token-kpis">
        <div><small>Modellaufrufe</small><strong>{formatNumber(run.stats.modelCalls)}</strong></div>
        <div><small>Input</small><strong>{formatNumber(run.stats.inputTokens)}</strong><QualityBadge quality={t.reportedCalls ? 'PROVIDER_CONFIRMED' : 'LOCALLY_ESTIMATED'} /></div>
        <div><small>Output</small><strong>{formatNumber(run.stats.outputTokens)}</strong><QualityBadge quality={t.reportedCalls ? 'PROVIDER_CONFIRMED' : 'LOCALLY_ESTIMATED'} /></div>
        <div><small>Aus Cache</small><strong>{t.cached ? formatNumber(t.cached) : '–'}</strong><QualityBadge quality={t.cached ? 'PROVIDER_CONFIRMED' : 'UNKNOWN'} /></div>
        <div><small>Gesendet</small><strong>{formatBytes(t.requestBytes ?? 0)}</strong><QualityBadge quality="DIRECTLY_MEASURED" /></div>
        <div><small>Eingespart</small><strong>{saved ? `≈ ${formatNumber(saved)} (${Math.round((saved / (estimated + saved || 1)) * 100)} %)` : '–'}</strong><QualityBadge quality="LOCALLY_ESTIMATED" /></div>
      </div>
      <div class="token-bar" role="img" aria-label="Aufschlüsselung der gesendeten Tokens (geschätzt)">{parts.map((part) => <i key={part.key} class={`tb-${part.key}`} style={{ width: `${(part.value / total) * 100}%` }} />)}</div>
      <div class="token-legend">{parts.map((part) => <span key={part.key}><i class={`tb-${part.key}`} />{part.label} {Math.round((part.value / total) * 100)} %</span>)}</div>
      <details class="token-calls"><summary>Einzelne Aufrufe ({calls.length})</summary>
        <div class="token-call-list">{calls.map((event) => {
          const tokens = event.data!.tokens as Record<string, number | null>;
          return <div class="token-call" key={event.seq}><strong class="clamp1">{String(event.data?.model ?? '')}</strong><span>{formatNumber(Number(event.data?.inputTokens ?? 0))} → {formatNumber(Number(event.data?.outputTokens ?? 0))}{event.data?.reported ? '' : ' (geschätzt)'}</span><small class="muted">{tokens.toolCount} Werkzeuge · Schemata ≈ {formatNumber(tokens.toolSchemas ?? 0)} · {formatBytes(tokens.requestBytes ?? 0)}{tokens.cached ? ` · Cache ${formatNumber(tokens.cached)}` : ''}</small></div>;
        })}</div>
      </details>
      <p class="muted small">Input/Output: vom Anbieter gemeldet, sonst geschätzt. „Gesendet“: gemessene Größe der Requests. Aufschlüsselung und Ersparnis (gegenüber dem Senden aller Werkzeuge und des ungekürzten Verlaufs): geschätzt mit ≈ 3,5 Zeichen je Token.</p>
    </section>
  );
}

export function RunResources({ run, events = [] }: { run: Run; events?: AgentEvent[] }) {
  const now = useNow(5000);
  const worker = workers.value.find((item) => item.id === run.lease?.workerId);
  const snapshots = worker ? workerSnapshots(worker, now, effectiveSettings.value.resourceProtection.thresholds) : [];
  return (
    <div class="res-list">
      <TokenAnalysis run={run} events={events} />
      <div class="res-row"><span>Worker</span><strong>{worker ? worker.label : run.lease ? run.lease.workerId : 'keiner aktiv'}</strong></div>
      {snapshots.map((snapshot) => (
        <div class="res-row" key={snapshot.resourceId}>
          <span>{snapshot.label}</span>
          <strong>{snapshot.type === 'worker-session' ? (snapshot.remaining != null ? `noch ${formatDuration(snapshot.remaining)}` : 'unbekannt') : snapshot.type === 'cpu' ? `${snapshot.used?.toFixed(2)} / ${snapshot.limit}` : snapshot.limit != null ? `${formatBytes(snapshot.remaining)} frei von ${formatBytes(snapshot.limit)}` : 'unbekannt'}</strong>
          <QualityBadge quality={snapshot.quality} />
          {snapshot.ratio != null ? <Meter ratio={snapshot.ratio} /> : null}
        </div>
      ))}
      <div class="res-row"><span>Tokens (Lauf)</span><strong>{run.stats.inputTokens.toLocaleString('de-DE')} in · {run.stats.outputTokens.toLocaleString('de-DE')} out · {run.stats.modelCalls} Aufrufe</strong></div>
      <div class="res-row"><span>Sitzungen</span><strong>{run.chain?.sessions ?? 0} (Kette {run.chain?.count ?? 0})</strong></div>
      <div class="res-row"><span>Letzter Checkpoint</span><strong>{run.lastCheckpointAt ? relTime(run.lastCheckpointAt, now) : '–'}</strong></div>
      <div class="res-row"><span>Priorität</span><select value={run.priority} onChange={(event) => void setRunPriority(run, Number((event.target as HTMLSelectElement).value))}>{[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value} {value === 1 ? '(höchste)' : value === 5 ? '(niedrigste)' : ''}</option>)}</select></div>
      {worker?.links.runUrl ? <a class="link small" href={worker.links.runUrl} target="_blank" rel="noopener noreferrer">GitHub-Actions-Lauf öffnen <Icon name="external" size={12} /></a> : null}
    </div>
  );
}

export type WorkspaceTab = 'live' | 'activity' | 'tasks' | 'agents' | 'models' | 'files' | 'results' | 'checkpoints' | 'resources';

const RATING_TONE = { full: 'green', mostly: 'blue', limited: 'amber', unsuitable: 'red' } as const;
const SWITCH_MODE = { auto: 'Automatic Smart Switch', ask: 'Ask Before Switching', lock: 'Manual Model Lock' } as const;

/** Gesamten Agentenverlauf (Nachrichten, Werkzeuge mit Ein-/Ausgaben, Diffs, Ergebnis) in die Zwischenablage. */
/** Verlauf in die Zwischenablage – eingeklappte Karten laden die Daten dafür einmalig nach. */
export async function copyRunTranscript(run: Run, data: ReturnType<typeof useRunData>) {
  let events = data.events; let agents = data.agents;
  if (!events.length && db.value) { events = (await db.value.query<{ events: AgentEvent[] }>(`runs/${run.id}/events`, { orderBy: ['seq', 'asc'] })).flatMap((batch) => batch.events); agents = await db.value.query<AgentInstance>(`runs/${run.id}/agents`); }
  if (await copyText(buildRunTranscript(run, events, agents))) toast('Agentenverlauf kopiert.', 'success');
}

export function CopyRunButton({ run, data }: { run: Run; data: ReturnType<typeof useRunData> }) {
  const [done, setDone] = useState(false);
  return <IconButton icon={done ? 'check' : 'copy'} label="Verlauf kopieren" onClick={async () => {
    // Eingeklappte Karten laden keine Live-Daten – für den Export einmalig nachladen.
    let events = data.events; let agents = data.agents;
    if (!events.length && db.value) { events = (await db.value.query<{ events: AgentEvent[] }>(`runs/${run.id}/events`, { orderBy: ['seq', 'asc'] })).flatMap((batch) => batch.events); agents = await db.value.query<AgentInstance>(`runs/${run.id}/agents`); }
    if (await copyText(buildRunTranscript(run, events, agents))) { setDone(true); setTimeout(() => setDone(false), 1500); toast('Agentenverlauf kopiert.', 'success'); } }} />;
}

/** Auftrag als Markdown-Bericht herunterladen (Aufgaben, Ergebnisse, Dateien, Checkpoints, Modellwechsel). */
function IconButtonExport({ run, data }: { run: Run; data: ReturnType<typeof useRunData> }) {
  const [busy, setBusy] = useState(false);
  return <IconButton icon="download" label="Bericht exportieren" disabled={busy} onClick={async () => {
    setBusy(true);
    try {
      const store = db.value!;
      const [checkpoints, handoffs] = await Promise.all([store.query<Checkpoint>(`runs/${run.id}/checkpoints`, { orderBy: ['seq', 'asc'], limit: 100 }), store.query<HandoffRecord>(`runs/${run.id}/handoffs`, { orderBy: ['seq', 'asc'], limit: 50 })]);
      const report = buildRunReport(run, { tasks: data.tasks, agents: data.agents, artifacts: data.artifacts, checkpoints, handoffs, events: data.events });
      downloadText(`agentix-${run.title.replace(/[^\wäöüÄÖÜß-]+/g, '-').slice(0, 50)}.md`, report);
      toast('Bericht exportiert.', 'success');
    } catch (error) { toast(error instanceof Error ? error.message : String(error), 'error'); } finally { setBusy(false); }
  }} />;
}

/** Ask Before Switching: Vorschläge mit Kompatibilitätsbewertung – Auswahl per Tipp. */
export function ModelSwitchCard({ run }: { run: Run }) {
  const pending = run.pendingModelSwitch;
  const [busy, setBusy] = useState<string | null>(null);
  if (!pending) return null;
  return (
    <div class="switch-card" role="group" aria-label="Modellauswahl">
      <div class="switch-head"><Icon name="repeat" size={18} /><div><strong>Modellwechsel: bitte auswählen</strong><p class="small">{TRIGGER_LABEL[pending.trigger]} bei {pending.fromModel?.split('::')[1] ?? 'bisherigem Modell'}{pending.taskTitle ? ` · Aufgabe „${pending.taskTitle}“` : ''} · Stand gesichert in Checkpoint #{pending.checkpointSeq}</p></div></div>
      <div class="switch-options">{pending.proposals.map((proposal) => (
        <div class="switch-option" key={proposal.modelKey}>
          <div class="grow"><strong class="clamp1">{proposal.label}</strong> <Pill tone={RATING_TONE[proposal.rating]}>{RATING_LABEL[proposal.rating]} · {proposal.score}</Pill>
            <p class="small muted clamp2">{[...proposal.warnings.slice(0, 2), ...proposal.reasons.slice(0, 2)].join(' · ')}</p>
            <small class="muted">Restkontingent: {proposal.remaining ? proposal.remaining.text : 'unbekannt'}{proposal.contextWindow ? ` · Kontext ${proposal.contextWindow.toLocaleString('de-DE')}` : ''}</small></div>
          <Button size="sm" variant={proposal.rating === 'full' || proposal.rating === 'mostly' ? 'primary' : 'secondary'} loading={busy === proposal.modelKey} onClick={async () => { setBusy(proposal.modelKey); try { await chooseModelSwitch(run, proposal.modelKey); } finally { setBusy(null); } }}>Übernehmen</Button>
        </div>
      ))}</div>
    </div>
  );
}

/** Steuerung laufender Aufträge: Anweisung senden bzw. abgeschlossene Aufträge weiterführen. */
export function SteerBox({ run }: { run: Run }) {
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false);
  const done = run.status === 'completed' || run.status === 'cancelled';
  if (run.status === 'failed' && !run.repo) return null;
  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try { if (done) await continueRun(run, text.trim()); else await sendInstruction(run, text.trim()); setText(''); }
    catch (error) { toast(error instanceof Error ? error.message : String(error), 'error'); } finally { setBusy(false); }
  };
  const pending = Object.entries(run.control?.instructions ?? {}).filter(([id]) => !run.control?.instructionsHandled?.[id]).length;
  return (
    <form class="steer" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <input value={text} onInput={(event) => setText((event.target as HTMLInputElement).value)} placeholder={done ? 'Weiterarbeiten: nächster Auftrag auf demselben Stand …' : 'Anweisung an den Agenten, z. B. „Nutze TypeScript statt JavaScript“'} aria-label={done ? 'Weiterarbeiten' : 'Anweisung an den Agenten'} />
      <Button type="submit" size="sm" icon={done ? 'play' : 'send'} loading={busy} disabled={!text.trim()}>{done ? 'Weiterarbeiten' : 'Senden'}</Button>
      {pending ? <small class="muted steer-note">{pending} Anweisung{pending > 1 ? 'en' : ''} unterwegs – der Agent übernimmt sie am nächsten Arbeitsschritt.</small> : null}
    </form>
  );
}

function ModelsPanel({ run, agents }: { run: Run; agents: AgentInstance[] }) {
  const handoffs = useQuery<HandoffRecord>(`runs/${run.id}/handoffs`, { orderBy: ['seq', 'desc'], limit: 30 }) ?? [];
  const now = useNow(5000);
  const [target, setTarget] = useState('');
  const policy: ModelPolicy = run.modelPolicy ?? effectiveSettings.value.modelSwitch ?? { mode: 'auto', lockedModel: null };
  const toolModels = models.value.filter((model) => model.enabled && model.capabilities.includes('tools') && model.costClass !== 'paid');
  const active = !['completed', 'cancelled', 'failed'].includes(run.status);
  return (
    <div class="stack">
      <Card title="Aktive Modelle">
        {agents.length ? agents.map((agent) => <div class="res-row" key={agent.id}><span>{agent.name}</span><strong>{agent.model ?? '–'}</strong><small class="muted">{agent.providerId ?? ''} · {agent.status}</small></div>) : <p class="muted small">Noch kein Agent gestartet.</p>}
      </Card>
      <Card title="Wechselmodus">
        <div class="row-wrap">
          <select value={policy.mode} disabled={!active} aria-label="Wechselmodus" onChange={(event) => { const mode = (event.target as HTMLSelectElement).value as ModelPolicy['mode']; void setRunModelPolicy(run, { mode, lockedModel: mode === 'lock' ? policy.lockedModel ?? toolModels[0]?.id ?? null : null }); }}>
            {(Object.keys(SWITCH_MODE) as Array<ModelPolicy['mode']>).map((mode) => <option key={mode} value={mode}>{SWITCH_MODE[mode]}</option>)}
          </select>
          {policy.mode === 'lock' ? <select value={policy.lockedModel ?? ''} disabled={!active} aria-label="Festgelegtes Modell" onChange={(event) => void setRunModelPolicy(run, { mode: 'lock', lockedModel: (event.target as HTMLSelectElement).value })}>{toolModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</select> : null}
        </div>
        <p class="muted small">Änderungen gelten ab der nächsten Worker-Sitzung bzw. dem nächsten Übergabepunkt. Kostenpflichtige Modelle sind nie Ersatzkandidaten.</p>
        {active ? <div class="row-wrap">
          <select value={target} onChange={(event) => setTarget((event.target as HTMLSelectElement).value)} aria-label="Zielmodell"><option value="">Supervisor wählt das beste kostenlose Modell</option>{toolModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</select>
          <Button size="sm" icon="repeat" onClick={() => void requestModelSwitch(run, target || null)}>Modell wechseln</Button>
          {run.control?.modelSwitchRequest ? <Pill tone="blue" dot>Wechsel angefordert</Pill> : null}
        </div> : null}
      </Card>
      <Card title="Wechselverlauf">
        {handoffs.length ? <ol class="handoff-list">{handoffs.map((handoff) => (
          <li key={handoff.seq}>
            <div class="row-between"><strong>#{handoff.seq} {handoff.fromModel?.split('::')[1] ?? '–'} → {handoff.toModel?.split('::')[1] ?? '–'}</strong><Pill tone={handoff.status === 'completed' ? 'green' : handoff.status === 'failed' || handoff.status === 'paused' ? 'red' : 'amber'}>{({ started: 'gestartet', 'awaiting-choice': 'wartet auf Auswahl', validating: 'Validierung', completed: 'abgeschlossen', failed: 'abgelehnt', paused: 'pausiert', interrupted: 'unterbrochen' } as const)[handoff.status]}</Pill></div>
            <p class="small">{TRIGGER_LABEL[handoff.trigger]} · {relTime(handoff.at, now)} · Checkpoint #{handoff.checkpointSeq} · Paket {handoff.packageFormat} ({handoff.packageIntegrity.slice(0, 10)}…)</p>
            {handoff.compat ? <p class="small"><Pill tone={RATING_TONE[handoff.compat.rating]}>{RATING_LABEL[handoff.compat.rating]} · {handoff.compat.score}</Pill> {handoff.compat.warnings[0] ?? ''}</p> : null}
            {handoff.validation ? <p class="small muted">Validierung: {handoff.validation.passed ? 'bestanden' : 'nicht bestanden'} ({handoff.validation.checks.filter((check) => check.ok).length}/{handoff.validation.checks.length} Prüfpunkte, {handoff.validation.attempts} Versuch{handoff.validation.attempts === 1 ? '' : 'e'})</p> : null}
            {handoff.problems.length ? <p class="small muted">Probleme: {handoff.problems.slice(0, 2).join(' · ')}</p> : null}
          </li>
        ))}</ol> : <p class="muted small">Bisher kein Modellwechsel. Bei Limits, Ausfällen oder auf Wunsch übernimmt ein anderes kostenloses Modell – mit Übergabepaket und Validierung.</p>}
        {run.supervisor?.pendingReview ? <div class="run-note"><Icon name="shield" size={14} /> Unabhängige QA-Prüfung nach dem Modellwechsel steht vor dem Abschluss noch aus.</div> : null}
      </Card>
    </div>
  );
}
/** Einheitlicher Agent Workspace (Desktop: Seitenleiste, Mobil: Sheet mit Tabs). */
// ───────────── Live-Deck: Terminal, Aufgaben, Vorschau ─────────────

const TERMINAL_TOOLS = new Set(['run_command', 'run_python', 'run_node', 'blender_run', 'blender_render', 'ffmpeg', 'unreal_build', 'git_commit', 'git_push', 'git_pull', 'git_status', 'git_diff', 'preview_web', 'archive_extract', 'download_file']);

function commandLine(event: AgentEvent): string {
  const args = (event.data?.args ?? {}) as Record<string, unknown>;
  const list = (value: unknown) => (Array.isArray(value) ? value.map(String).join(' ') : '');
  switch (event.tool) {
    case 'run_command': return `${String(args.command ?? '')} ${list(args.args)}`.trim();
    case 'run_python': return `python3 · ${String(args.code ?? '').split('\n').find((line) => line.trim()) ?? ''}`;
    case 'run_node': return `node · ${String(args.code ?? '').split('\n').find((line) => line.trim()) ?? ''}`;
    case 'ffmpeg': return `ffmpeg ${list(args.args)}`;
    case 'git_commit': return `git commit -m "${String(args.message ?? '')}"`;
    default: return `${event.tool?.replace(/_/g, ' ')} ${Object.values(args).filter((value) => typeof value === 'string').join(' ')}`.trim();
  }
}

/** Terminal aus echten Werkzeugereignissen: Befehl, Status, letzte Ausgabezeilen. */
export function TerminalView({ events, max = 30 }: { events: AgentEvent[]; max?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const finished = new Set(events.filter((event) => event.callId && event.status !== 'started').map((event) => event.callId));
  const rows = events.filter((event) => event.kind === 'tool' && event.tool && TERMINAL_TOOLS.has(event.tool) && !(event.status === 'started' && event.callId && finished.has(event.callId))).slice(-max);
  useEffect(() => { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; }, [rows.length, rows.at(-1)?.status]);
  return (
    <div class="terminal" ref={ref} role="log" aria-label="Terminal">
      {rows.length ? rows.map((event) => {
        const output = (event.detail ?? '').split('\n').filter((line) => line.trim()).slice(-14).join('\n');
        return (
          <div key={event.id} class={`term-entry term-${event.status}`}>
            <div class="term-cmd"><span class="term-prompt">$</span><span class="term-text">{commandLine(event).slice(0, 400)}</span>{event.durationMs != null ? <span class="term-dur">{formatDuration(event.durationMs)}</span> : null}</div>
            {event.status === 'started' ? <div class="term-out"><span class="term-cursor" /></div> : output ? <pre class="term-out">{output}</pre> : null}
          </div>
        );
      }) : <p class="term-empty">Noch keine Befehle. Sobald der Agent etwas ausführt, erscheint es hier live.</p>}
    </div>
  );
}

function TaskChecklist({ tasks }: { tasks: TaskNode[] }) {
  const root = tasks.find((task) => task.parentId === null);
  const items = tasks.filter((task) => task.parentId !== null).sort((a, b) => a.order - b.order).slice(0, 30);
  if (!items.length) return <p class="muted small">{root ? 'Der Agent plant noch.' : 'Noch kein Aufgabenplan.'}</p>;
  return (
    <ol class="checklist">{items.map((task) => (
      <li key={task.id} class={`check-${task.status}`}>
        <span class="check-dot" aria-hidden="true">{task.status === 'completed' ? <Icon name="check" size={11} /> : task.status === 'failed' ? <Icon name="close" size={11} /> : task.status === 'running' ? <span class="pulse" /> : null}</span>
        <span class="clamp1">{task.title}</span>
      </li>
    ))}</ol>
  );
}

/** Kontextnutzung des letzten Modellaufrufs (geschätzt) und Aufschlüsselung des Auftrags – wie die Kontextanzeige in Claude Code. */
function DeckContext({ run, data }: { run: Run; data: ReturnType<typeof useRunData> }) {
  const last = [...data.events].reverse().find((event) => event.kind === 'model' && event.status === 'ok' && event.data?.tokens);
  if (!last) return null;
  const tokens = last.data!.tokens as Record<string, number | null>;
  const model = models.value.find((item) => item.providerId === last.data?.providerId && item.modelId === last.data?.model);
  const window = model?.contextWindow ?? null;
  const used = Number(tokens.estimatedInput ?? 0);
  const parts = [{ key: 'system', label: 'System', value: Number(tokens.system ?? 0) }, { key: 'tools', label: 'Werkzeuge', value: Number(tokens.toolSchemas ?? 0) }, { key: 'context', label: 'Verlauf', value: Number(tokens.context ?? 0) }];
  return (
    <section class="deck-card"><header><Icon name="gauge" size={14} /> Kontext</header>
      <div class="deck-ctx"><strong>{window ? `${Math.round((used / window) * 100)} % genutzt` : `≈ ${formatNumber(used)} Tokens`}</strong><small class="muted">{window ? `${formatNumber(used)} / ${formatNumber(window)}` : 'Kontextfenster unbekannt'} · geschätzt</small></div>
      <div class="token-bar" role="img" aria-label="Kontextaufteilung">{parts.map((part) => <i key={part.key} class={`tb-${part.key}`} style={{ width: `${window ? (part.value / window) * 100 : (part.value / (used || 1)) * 100}%` }} />)}</div>
      <ul class="deck-legend">{parts.map((part) => <li key={part.key}><i class={`tb-${part.key}`} />{part.label}<b>{formatNumber(part.value)}</b></li>)}{run.tokenStats?.cached ? <li><i />Aus Cache (gemeldet)<b>{formatNumber(run.tokenStats.cached)}</b></li> : null}</ul>
    </section>
  );
}

/** Geänderte Dateien mit +/− (Ausgaben). */
function DeckOutputs({ data }: { data: ReturnType<typeof useRunData> }) {
  const files = fileActivity(data.events).filter((entry) => entry.ops.some((op) => op !== 'read' && op !== 'check')).slice(0, 12);
  if (!files.length) return null;
  return (
    <section class="deck-card"><header><Icon name="file" size={14} /> Ausgaben</header>
      <ul class="deck-list">{files.map((entry) => { const stat = diffStat(entry.events); return <li key={entry.path}><Icon name="code" size={13} /><span class="clamp1">{entry.path.split('/').pop()}</span><small class="step-stat">{stat.added ? <b class="add">+{stat.added}</b> : null}{stat.removed ? <b class="del">−{stat.removed}</b> : null}{!stat.added && !stat.removed ? <span class="muted">{entry.ops.includes('create') ? 'neu' : entry.ops.at(-1)}</span> : null}</small></li>; })}</ul>
    </section>
  );
}

/** Mehrere Live-Ansichten zugleich – auf großen Bildschirmen als eigene Spalte. */
export function LiveDeck({ run, column = false }: { run: Run; column?: boolean }) {
  const data = useRunData(run.id);
  const now = useNow(1000);
  const latest = [...data.artifacts].filter((artifact) => artifact.kind === 'image' || artifact.kind === 'video').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  const [preview, setPreview] = useState(false);
  const progress = progressOf(data.tasks, data.tasks.find((task) => task.parentId === null)?.id ?? null);
  const tools = data.events.filter((event) => (event.kind === 'tool' || event.kind === 'integration') && event.status !== 'started').length;
  const files = fileActivity(data.events).filter((entry) => entry.ops.some((op) => op !== 'read')).length;
  const time = elapsed(run, now);
  return (
    <div class={`live-deck ${column ? 'column' : ''}`}>
      <div class="deck-stats">
        <div><small>Laufzeit</small><strong>{time != null ? formatDuration(time) : '–'}</strong></div>
        <div><small>Aufgaben</small><strong>{progress.total ? `${progress.done}/${progress.total}` : '–'}</strong></div>
        <div><small>Aktionen</small><strong>{tools}</strong></div>
        <div><small>Dateien</small><strong>{files}</strong></div>
      </div>
      <section class="deck-card deck-terminal"><header><Icon name="code" size={14} /> Terminal{run.status === 'running' ? <span class="live-dot" aria-label="live" /> : null}</header><TerminalView events={data.events} /></section>
      <section class="deck-card"><header><Icon name="tasks" size={14} /> Aufgaben</header>{progress.ratio != null ? <Meter ratio={progress.ratio} tone="ok" label="Aufgabenfortschritt" /> : null}<TaskChecklist tasks={data.tasks} /></section>
      <DeckContext run={run} data={data} />
      <DeckOutputs data={data} />
      {data.agents.some((agent) => agent.parentId) ? <section class="deck-card"><header><Icon name="agent" size={14} /> Hintergrundaufgaben</header><ul class="deck-list">{data.agents.filter((agent) => agent.parentId).map((agent) => <li key={agent.id}><span class={`run-orb ${agent.status === 'running' ? 'running' : agent.status === 'failed' ? 'failed' : 'completed'}`} /><span class="clamp1">{agent.name}</span><small class="muted clamp1">{agent.status === 'running' ? agent.currentActivity ?? 'arbeitet' : agent.status === 'completed' ? 'fertig' : agent.status}</small></li>)}</ul></section> : null}
      {latest ? <section class="deck-card"><header><Icon name="image" size={14} /> Letzte Vorschau</header><VisualPreview artifact={latest} onOpen={() => setPreview(true)} /><small class="muted clamp1">{latest.name}</small><Sheet open={preview} title={latest.name} onClose={() => setPreview(false)} wide><ArtifactViewer artifact={latest} /></Sheet></section> : null}
    </div>
  );
}

export function WorkspacePanel({ run, tab, onTab, deckColumn = false }: { run: Run; tab: WorkspaceTab; onTab: (tab: WorkspaceTab) => void; deckColumn?: boolean }) {
  const data = useRunData(run.id);
  const now = useNow(2000);
  const [file, setFile] = useState<string | null>(null);
  const errors = data.events.filter((event) => event.status === 'error').length;
  return (
    <div class="workspace">
      <div class="workspace-head"><StatusPill status={run.status} /><strong class="clamp1">{run.title}</strong><RunControls run={run} compact now={now} /><CopyRunButton run={run} data={data} /><IconButtonExport run={run} data={data} /></div>
      <ModelSwitchCard run={run} />
      <SteerBox run={run} />
      <Tabs compact value={deckColumn && tab === 'live' ? 'activity' : tab} onChange={onTab} tabs={[
        ...(deckColumn ? [] : [{ id: 'live' as const, label: 'Live', icon: 'code' }]),
        { id: 'activity', label: 'Aktivität', icon: 'clock', count: errors || null },
        { id: 'tasks', label: 'Aufgaben', icon: 'tasks', count: data.tasks.length - 1 > 0 ? data.tasks.length - 1 : null },
        { id: 'agents', label: 'Agenten', icon: 'agent', count: data.agents.length || null },
        { id: 'models', label: 'Modelle', icon: 'repeat', count: run.supervisor?.handoffSeq || null },
        { id: 'files', label: 'Dateien', icon: 'file' },
        { id: 'results', label: 'Ergebnisse', icon: 'image', count: data.artifacts.length || null },
        { id: 'checkpoints', label: 'Checkpoints', icon: 'history', count: run.checkpointSeq || null },
        { id: 'resources', label: 'Ressourcen', icon: 'gauge' },
      ]} />
      <div class="workspace-body">
        {tab === 'live' && !deckColumn ? <LiveDeck run={run} /> : null}
        {tab === 'activity' || (deckColumn && tab === 'live') ? <Timeline events={data.events} agents={data.agents} artifacts={data.artifacts} onOpenFile={setFile} limit={120} /> : null}
        {tab === 'tasks' ? <TasksPanel tasks={data.tasks} agents={data.agents} /> : null}
        {tab === 'models' ? <ModelsPanel run={run} agents={data.agents} /> : null}
        {tab === 'agents' ? <AgentsPanel agents={data.agents} events={data.events} tasks={data.tasks} onOpenFile={setFile} /> : null}
        {tab === 'files' ? <FilesPanel events={data.events} onOpenFile={setFile} /> : null}
        {tab === 'results' ? <Gallery artifacts={data.artifacts} /> : null}
        {tab === 'checkpoints' ? <CheckpointsPanel runId={run.id} /> : null}
        {tab === 'resources' ? <RunResources run={run} events={data.events} /> : null}
      </div>
      <Sheet open={Boolean(file)} title="Datei" onClose={() => setFile(null)} wide>{file ? <FileDetail path={file} events={data.events} artifacts={data.artifacts} run={run} /> : null}</Sheet>
    </div>
  );
}
