import { useEffect, useMemo, useState } from 'preact/hooks';
import { fileActivity, groupEvents, toolLabel, type ActivityGroup } from '../../core/events';
import { workerSnapshots } from '../../core/resources/worker';
import { buildTree, progressOf, type TaskTreeNode } from '../../core/tasks';
import type { AgentEvent, AgentInstance, Artifact, Checkpoint, FileOp, Run, TaskNode } from '../../core/types';
import { formatBytes, formatDuration } from '../../core/util';
import { clock, relTime, useNow, useQuery } from '../hooks';
import { answerApproval, cancelRun, dispatches, githubClient, pauseRun, resumeRun, setRunPriority } from '../services/runs';
import { effectiveSettings, workers } from '../state';
import { Icon } from '../ui/icons';
import { DiffView, Markdown } from '../ui/markdown';
import { Button, Collapse, Empty, Meter, Pill, QualityBadge, Sheet, StatusPill, Tabs, useConfirm } from '../ui/primitives';

export function useRunData(runId: string | null, live = true) {
  const events = useQuery<{ events: AgentEvent[]; seq: number }>(runId && live ? `runs/${runId}/events` : null, { orderBy: ['seq', 'asc'] });
  const tasks = useQuery<TaskNode>(runId ? `runs/${runId}/tasks` : null);
  const agents = useQuery<AgentInstance>(runId ? `runs/${runId}/agents` : null);
  const artifacts = useQuery<Artifact>(runId ? `runs/${runId}/artifacts` : null);
  const flat = useMemo(() => (events ?? []).flatMap((batch) => batch.events).sort((a, b) => a.seq - b.seq), [events]);
  return { events: flat, loading: events === undefined, tasks: tasks ?? [], agents: agents ?? [], artifacts: artifacts ?? [] };
}

const OP_LABEL: Record<FileOp, string> = { read: 'gelesen', create: 'erstellt', modify: 'geändert', delete: 'gelöscht', download: 'heruntergeladen', extract: 'extrahiert', save: 'gespeichert', check: 'geprüft', move: 'verschoben', copy: 'kopiert' };
const KIND_ICON: Record<string, string> = { status: 'sparkle', message: 'chat', plan: 'tasks', task: 'check', tool: 'tool', file: 'file', checkpoint: 'history', subagent: 'agent', resource: 'gauge', error: 'alert', approval: 'shield', artifact: 'image', worker: 'cloud', model: 'brain' };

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

/** Live-Aktivitätschronik: ausschließlich aus gespeicherten Ereignissen des Runners. */
export function Timeline({ events, agents, onOpenFile, limit = 40, agentId = null }: { events: AgentEvent[]; agents: AgentInstance[]; onOpenFile: (path: string) => void; limit?: number; agentId?: string | null }) {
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
          : group.events[0].kind === 'message'
            ? <li key={group.id} class="ev-message"><Markdown text={group.events[0].detail ?? group.events[0].title} />{group.agentId !== 'main' ? <span class="ev-agent">{agentMap.get(group.agentId)?.name}</span> : null}</li>
            : <EventRow key={group.id} event={group.events[0]} agents={agentMap} onOpenFile={onOpenFile} />)}
      </ol>
    </div>
  );
}

function elapsed(run: Run, now: number) { return run.startedAt ? (run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt) : null; }

export function RunControls({ run, compact, now }: { run: Run; compact?: boolean; now?: number }) {
  const { ask, dialog } = useConfirm();
  const active = ['running', 'waiting', 'ready', 'pending'].includes(run.status);
  // Lease abgelaufen: der Worker hat sich ohne Abmeldung beendet (Absturz, Sitzungsende) – Recovery anbieten.
  const stale = run.status === 'running' && (!run.lease || Date.parse(run.lease.expiresAt) < (now ?? Date.now()));
  if (stale) return <div class="run-controls"><Button size="sm" variant="primary" icon="play" onClick={() => void resumeRun(run)}>Neuen Worker starten</Button>{dialog}</div>;
  return (
    <div class="run-controls">
      {run.status === 'running' || (run.status === 'ready' && run.lease) ? <Button size="sm" icon="pause" onClick={() => void pauseRun(run)} disabled={run.control?.pauseRequested}>{run.control?.pauseRequested ? 'Pausiert gleich…' : compact ? '' : 'Pausieren'}</Button> : null}
      {['paused', 'failed', 'waiting', 'ready', 'cancelled'].includes(run.status) && !run.pendingApproval ? <Button size="sm" variant="primary" icon="play" onClick={() => void resumeRun(run)}>{run.status === 'ready' ? 'Worker starten' : 'Fortsetzen'}</Button> : null}
      {active ? <Button size="sm" variant="ghost" icon="stop" onClick={async () => { if (await ask('Auftrag abbrechen?', 'Der bisherige Stand (Dateien, Checkpoints, Ergebnisse) bleibt erhalten.', 'Abbrechen', true)) await cancelRun(run); }}>{compact ? '' : 'Abbrechen'}</Button> : null}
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
    const waited = formatDuration(now - dispatch.since);
    const text = {
      requested: 'Worker wird bei GitHub angefordert …',
      queued: `Worker wartet bei GitHub Actions auf einen freien Runner (${waited}) …`,
      in_progress: `Worker startet bei GitHub Actions (${waited}) – er übernimmt den Auftrag in Kürze.`,
      'picked-up': '', finished: '',
      failed: dispatch.detail ?? 'Worker ist fehlgeschlagen.',
      'not-found': dispatch.detail ?? 'Kein Worker-Lauf gefunden.',
      error: `Worker konnte nicht angefordert werden: ${dispatch.detail ?? ''}`,
    }[dispatch.state];
    const bad = ['failed', 'not-found', 'error'].includes(dispatch.state);
    return <div class={`run-note worker-note ${bad ? 'error' : ''}`} role="status"><Icon name={bad ? 'alert' : 'cloud'} size={15} /> <span>{text}{dispatch.detail && !bad ? ` ${dispatch.detail}` : ''} {open}</span>{bad ? <Button size="sm" variant="ghost" icon="play" onClick={() => void resumeRun(run)}>Erneut versuchen</Button> : null}</div>;
  }
  if (run.workerError && !leased && !isTerminalStatus(run.status)) return <div class="run-note worker-note error" role="status"><Icon name="alert" size={15} /> <span>Letzter Worker-Start ist fehlgeschlagen ({relTime(run.workerError.at, now)}): {run.workerError.message} {open}</span></div>;
  if (dispatch?.state === 'finished' && run.status === 'ready' && !leased) return <div class="run-note worker-note error" role="status"><Icon name="alert" size={15} /> <span>Der Worker-Lauf ist beendet, hat den Auftrag aber nicht übernommen. {open}</span></div>;
  return null;
}
const isTerminalStatus = (status: Run['status']) => ['completed', 'cancelled'].includes(status);

/** Kompakte Auftragskarte direkt im Chat. */
export function RunCard({ run, onOpenWorkspace, onOpenFile }: { run: Run; onOpenWorkspace: () => void; onOpenFile: (path: string) => void }) {
  const now = useNow();
  const data = useRunData(run.id);
  const progress = progressOf(data.tasks, data.tasks.find((task) => task.parentId === null)?.id ?? null);
  const subagents = data.agents.filter((agent) => agent.parentId);
  const images = data.artifacts.filter((artifact) => artifact.kind === 'image').slice(-4);
  const [expanded, setExpanded] = useState(true);
  const time = elapsed(run, now);
  return (
    <article class={`run-card run-${run.status}`} aria-live="polite">
      <header class="run-head">
        <button type="button" class="run-head-main" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          <span class={`run-orb ${run.status}`} aria-hidden="true" />
          <span class="run-title"><strong>{run.currentActivity || run.title}</strong><small><StatusPill status={run.status} />{progress.total ? <span>{progress.done}/{progress.total} Aufgaben</span> : null}{subagents.length ? <span>{subagents.length} Subagents</span> : null}{time != null ? <span>{formatDuration(time)}</span> : null}{run.checkpointSeq ? <span>Checkpoint #{run.checkpointSeq}</span> : null}</small></span>
          <Icon name="down" size={16} class={`ev-chev ${expanded ? 'open' : ''}`} />
        </button>
        <div class="run-head-actions"><RunControls run={run} compact now={now} /><Button size="sm" variant="ghost" icon="panel" onClick={onOpenWorkspace} aria-label="Arbeitsbereich öffnen">Details</Button></div>
      </header>
      {progress.ratio != null ? <Meter ratio={progress.ratio} tone="ok" label="Aufgabenfortschritt" /> : null}
      {run.pendingApproval ? (
        <div class="approval">
          <Icon name="shield" size={18} />
          <div><strong>Freigabe erforderlich</strong><p>{run.pendingApproval.reason}</p><pre>{JSON.stringify(run.pendingApproval.args, null, 2).slice(0, 1200)}</pre></div>
          <div class="approval-actions"><Button size="sm" variant="primary" icon="check" onClick={() => void answerApproval(run, 'approved')}>Erlauben</Button><Button size="sm" onClick={() => void answerApproval(run, 'denied')}>Ablehnen</Button></div>
        </div>
      ) : null}
      {run.status === 'running' && (!run.lease || Date.parse(run.lease.expiresAt) < now) ? <div class="run-note error"><Icon name="alert" size={15} /> Der Worker meldet sich nicht mehr (Lease seit {relTime(run.lease?.expiresAt ?? run.updatedAt, now)} abgelaufen). Der Stand ist bis zum letzten Checkpoint gesichert – ein neuer Worker setzt dort fort.</div> : null}
      <WorkerNotice run={run} now={now} />
      {run.waitingReason && !run.pendingApproval && ['waiting', 'paused', 'ready'].includes(run.status) ? <div class="run-note"><Icon name="info" size={15} /> {run.waitingReason}{run.nextWakeAt ? ` · nächster Versuch ${relTime(run.nextWakeAt, now)}` : ''}</div> : null}
      {run.error && run.status === 'failed' ? <div class="run-note error"><Icon name="alert" size={15} /> {run.error}</div> : null}
      <Collapse open={expanded}>
        <Timeline events={data.events} agents={data.agents} onOpenFile={onOpenFile} limit={14} />
        {images.length ? <div class="run-thumbs">{images.map((artifact) => <ArtifactThumb key={artifact.id} artifact={artifact} />)}</div> : null}
      </Collapse>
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
        {progress?.total ? <span class="muted small">{progress.done}/{progress.total}</span> : null}
        <span class="muted small">P{task.priority}</span>
        <Icon name="down" size={14} class={`ev-chev ${open ? 'open' : ''}`} />
      </button>
      <Collapse open={open}>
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

const ROLE_ICON: Record<string, string> = { main: 'sparkle', research: 'search', coding: 'code', architecture: 'map', testing: 'bug', design: 'image', asset: 'layers', documentation: 'file', qa: 'shield' };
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

export function RunResources({ run }: { run: Run }) {
  const now = useNow(5000);
  const worker = workers.value.find((item) => item.id === run.lease?.workerId);
  const snapshots = worker ? workerSnapshots(worker, now, effectiveSettings.value.resourceProtection.thresholds) : [];
  return (
    <div class="res-list">
      <div class="res-row"><span>Worker</span><strong>{worker ? worker.label : run.lease ? run.lease.workerId : 'keiner aktiv'}</strong></div>
      {snapshots.map((snapshot) => (
        <div class="res-row" key={snapshot.resourceId}>
          <span>{snapshot.label}</span>
          <strong>{snapshot.type === 'worker-session' ? (snapshot.remaining != null ? `noch ${formatDuration(snapshot.remaining)}` : 'UNKNOWN') : snapshot.type === 'cpu' ? `${snapshot.used?.toFixed(2)} / ${snapshot.limit}` : snapshot.limit != null ? `${formatBytes(snapshot.remaining)} frei von ${formatBytes(snapshot.limit)}` : 'UNKNOWN'}</strong>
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

export type WorkspaceTab = 'activity' | 'tasks' | 'agents' | 'files' | 'results' | 'checkpoints' | 'resources';
/** Einheitlicher Agent Workspace (Desktop: Seitenleiste, Mobil: Sheet mit Tabs). */
export function WorkspacePanel({ run, tab, onTab }: { run: Run; tab: WorkspaceTab; onTab: (tab: WorkspaceTab) => void }) {
  const data = useRunData(run.id);
  const now = useNow(2000);
  const [file, setFile] = useState<string | null>(null);
  const errors = data.events.filter((event) => event.status === 'error').length;
  return (
    <div class="workspace">
      <div class="workspace-head"><StatusPill status={run.status} /><strong class="clamp1">{run.title}</strong><RunControls run={run} compact now={now} /></div>
      <Tabs compact value={tab} onChange={onTab} tabs={[
        { id: 'activity', label: 'Aktivität', icon: 'sparkle', count: errors || null },
        { id: 'tasks', label: 'Aufgaben', icon: 'tasks', count: data.tasks.length - 1 > 0 ? data.tasks.length - 1 : null },
        { id: 'agents', label: 'Agenten', icon: 'agent', count: data.agents.length || null },
        { id: 'files', label: 'Dateien', icon: 'file' },
        { id: 'results', label: 'Ergebnisse', icon: 'image', count: data.artifacts.length || null },
        { id: 'checkpoints', label: 'Checkpoints', icon: 'history', count: run.checkpointSeq || null },
        { id: 'resources', label: 'Ressourcen', icon: 'gauge' },
      ]} />
      <div class="workspace-body">
        {tab === 'activity' ? <Timeline events={data.events} agents={data.agents} onOpenFile={setFile} limit={120} /> : null}
        {tab === 'tasks' ? <TasksPanel tasks={data.tasks} agents={data.agents} /> : null}
        {tab === 'agents' ? <AgentsPanel agents={data.agents} events={data.events} tasks={data.tasks} onOpenFile={setFile} /> : null}
        {tab === 'files' ? <FilesPanel events={data.events} onOpenFile={setFile} /> : null}
        {tab === 'results' ? <Gallery artifacts={data.artifacts} /> : null}
        {tab === 'checkpoints' ? <CheckpointsPanel runId={run.id} /> : null}
        {tab === 'resources' ? <RunResources run={run} /> : null}
      </div>
      <Sheet open={Boolean(file)} title="Datei" onClose={() => setFile(null)} wide>{file ? <FileDetail path={file} events={data.events} artifacts={data.artifacts} run={run} /> : null}</Sheet>
    </div>
  );
}
