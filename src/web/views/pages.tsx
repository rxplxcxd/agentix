import { TemplateGallery, WorkflowCard, WorkflowEditor, type WorkflowDoc } from './workflows';
import { useMemo, useState } from 'preact/hooks';
import { describeSchedule, nextOccurrence, type Automation, type Schedule } from '../../core/automation';
import { fileActivity } from '../../core/events';
import { MODES } from '../../core/modes';
import { progressOf } from '../../core/tasks';
import { CATEGORY_LABEL, PLANNED_TOOLS, TOOL_SPECS, type ToolCategory } from '../../core/tools/spec';
import type { AgentEvent, AgentInstance, ModeId, Project, Run, TaskNode } from '../../core/types';
import { errorMessage, formatDuration, makeId } from '../../core/util';
import { navigate, relTime, useNow, useQuery } from '../hooks';
import { githubClient } from '../services/runs';
import { GitHub, WORKFLOW_FILE, workerWorkflow } from '../services/github';
import { cloud, db, effectiveSettings, projects, providers, runs, saveSettings, toast, workers } from '../state';
import { Icon, TOOL_ICON } from '../ui/icons';
import { Button, Card, Empty, Field, Meter, PageHeader, Pill, Sheet, StatusPill, Tabs, Toggle, useConfirm } from '../ui/primitives';
import { AgentsPanel, FileDetail, RunControls, TasksPanel, Timeline, useRunData } from './run';

function CloudOnly() {
  return <Empty icon="cloud" title="Nur mit Cloud-Anmeldung">Aufträge, Agenten und Ergebnisse werden in Firestore gespeichert. Melde dich an, um sie zu sehen.</Empty>;
}

// ─────────── Projekte ───────────
export function ProjectsView() {
  const [editing, setEditing] = useState<Project | null>(null);
  const [repos, setRepos] = useState<string[]>([]);
  const { ask, dialog } = useConfirm();
  const open = async (project: Project | null) => {
    const now = new Date().toISOString();
    setEditing(project ?? { id: makeId('proj'), name: '', description: '', instructions: '', repo: null, createdAt: now, updatedAt: now });
    const client = githubClient(); if (client) setRepos((await client.repos().catch(() => [])).map((repo) => repo.full_name));
  };
  const save = async () => {
    if (!editing?.name.trim()) { toast('Bitte einen Namen eingeben.', 'error'); return; }
    await db.value!.set(`projects/${editing.id}`, { ...editing, updatedAt: new Date().toISOString() } as unknown as Record<string, unknown>);
    setEditing(null);
  };
  return (
    <div class="content">
      <PageHeader title="Projekte" actions={<Button variant="primary" icon="plus" onClick={() => void open(null)}>Projekt</Button>}>Anweisungen, Repository und Chats an einem Ort.</PageHeader>
      {projects.value.length ? <div class="card-grid">{projects.value.map((project) => {
        const projectRuns = runs.value.filter((run) => run.projectId === project.id);
        return (
          <Card key={project.id} class="project-card" title={project.name} actions={<Button size="sm" variant="ghost" onClick={() => void open(project)}>Bearbeiten</Button>}>
            <p class="muted clamp3">{project.description || 'Keine Beschreibung'}</p>
            <div class="tag-row">{project.repo ? <Pill tone="blue"><Icon name="git" size={12} /> {project.repo.owner}/{project.repo.name}</Pill> : <Pill>kein Repository</Pill>}<Pill>{projectRuns.length} Aufträge</Pill>{projectRuns.some((run) => run.status === 'running') ? <Pill tone="green" dot>aktiv</Pill> : null}</div>
          </Card>
        );
      })}</div> : <Empty icon="folder" title="Noch keine Projekte" action={<Button variant="primary" onClick={() => void open(null)}>Erstes Projekt anlegen</Button>}>Ein Projekt hält Ziele, Anweisungen und ein GitHub-Repository zusammen.</Empty>}
      <Sheet open={Boolean(editing)} title={editing?.name ? 'Projekt bearbeiten' : 'Neues Projekt'} onClose={() => setEditing(null)}>
        {editing ? (
          <div class="stack">
            <Field label="Name"><input value={editing.name} onInput={(event) => setEditing({ ...editing, name: (event.target as HTMLInputElement).value })} /></Field>
            <Field label="Beschreibung"><textarea rows={2} value={editing.description} onInput={(event) => setEditing({ ...editing, description: (event.target as HTMLTextAreaElement).value })} /></Field>
            <Field label="Anweisungen für Agenten" hint="Werden jedem Agentenauftrag dieses Projekts mitgegeben (Konventionen, Ziele, Verbote)."><textarea rows={5} value={editing.instructions} onInput={(event) => setEditing({ ...editing, instructions: (event.target as HTMLTextAreaElement).value })} /></Field>
            <Field label="GitHub-Repository" hint="Der Cloud-Worker muss in diesem Repository installiert sein (Einrichtung).">
              <select value={editing.repo ? `${editing.repo.owner}/${editing.repo.name}` : ''} onChange={async (event) => {
                const value = (event.target as HTMLSelectElement).value;
                if (!value) { setEditing({ ...editing, repo: null }); return; }
                const [owner, name] = value.split('/'); const info = await githubClient()?.repo(owner, name).catch(() => null);
                setEditing({ ...editing, repo: { owner, name, defaultBranch: info?.default_branch ?? 'main' } });
              }}><option value="">kein Repository</option>{[...new Set([...(editing.repo ? [`${editing.repo.owner}/${editing.repo.name}`] : []), ...repos])].map((repo) => <option key={repo} value={repo}>{repo}</option>)}</select>
            </Field>
            {!repos.length ? <p class="muted small">Tresor entsperren und GitHub verbinden, um Repositories auszuwählen.</p> : null}
            <div class="sheet-actions">
              {projects.value.some((project) => project.id === editing.id) ? <Button variant="danger" icon="trash" onClick={async () => { if (await ask('Projekt löschen?', 'Gespräche und Aufträge bleiben erhalten, verlieren aber die Zuordnung.', 'Löschen', true)) { await db.value!.delete(`projects/${editing.id}`); setEditing(null); } }}>Löschen</Button> : null}
              <Button variant="primary" onClick={() => void save()}>Speichern</Button>
            </div>
          </div>
        ) : null}
      </Sheet>
      {dialog}
    </div>
  );
}

// ─────────── Agenten ───────────
function RunAgentsCard({ run }: { run: Run }) {
  const data = useRunData(run.id);
  const [file, setFile] = useState<string | null>(null);
  return (
    <Card title={<span class="row-gap"><StatusPill status={run.status} /> <span class="clamp1">{run.title}</span></span>} actions={<div class="row-gap"><RunControls run={run} compact now={Date.now()} /><Button size="sm" variant="ghost" onClick={() => run.chatId && navigate('chat', run.chatId)}>Chat</Button></div>}>
      <p class="muted small">{run.currentActivity}</p>
      <AgentsPanel agents={data.agents} events={data.events} tasks={data.tasks} onOpenFile={setFile} />
      <Sheet open={Boolean(file)} title="Datei" onClose={() => setFile(null)} wide>{file ? <FileDetail path={file} events={data.events} artifacts={data.artifacts} run={run} /> : null}</Sheet>
    </Card>
  );
}
/** Umschalter zwischen Aufträgen und laufenden Agenteninstanzen. */
function AgentTabs({ current }: { current: 'tasks' | 'agents' }) {
  return (
    <div class="segmented page-seg" role="tablist" aria-label="Ansicht">
      <button type="button" role="tab" aria-selected={current === 'tasks'} class={current === 'tasks' ? 'active' : ''} onClick={() => navigate('tasks')}>Aufträge</button>
      <button type="button" role="tab" aria-selected={current === 'agents'} class={current === 'agents' ? 'active' : ''} onClick={() => navigate('agents')}>Instanzen</button>
    </div>
  );
}

export function AgentsView() {
  if (!cloud.value) return <div class="content"><PageHeader title="Agenten" /><AgentTabs current="agents" /><CloudOnly /></div>;
  const active = runs.value.filter((run) => !run.chatRelay).filter((run) => ['running', 'waiting', 'ready', 'paused'].includes(run.status)).slice(0, 6);
  const recent = runs.value.filter((run) => !run.chatRelay && !active.includes(run)).slice(0, 4);
  return (
    <div class="content">
      <PageHeader title="Agenten" actions={<Button variant="primary" icon="compose" onClick={() => navigate('chat')}>Neuer Auftrag</Button>}>Jede gestartete Instanz mit Modell und Verlauf.</PageHeader>
      <AgentTabs current="agents" />
      {active.length ? active.map((run) => <RunAgentsCard key={run.id} run={run} />) : <Empty icon="agent" title="Gerade arbeitet kein Agent" action={<Button variant="primary" onClick={() => navigate('chat')}>Auftrag im Chat starten</Button>}>Starte im Chat einen Agentenauftrag. Der Hauptagent kann parallel spezialisierte Subagents einsetzen.</Empty>}
      {recent.length ? <><h2 class="section-title">Zuletzt</h2>{recent.map((run) => <RunAgentsCard key={run.id} run={run} />)}</> : null}
    </div>
  );
}

// ─────────── Aufgaben ───────────
function RunTaskCard({ run, open, onOpen }: { run: Run; open: boolean; onOpen: () => void }) {
  const now = useNow(10_000);
  const tasks = useQuery<TaskNode>(`runs/${run.id}/tasks`) ?? [];
  const agents = useQuery<AgentInstance>(open ? `runs/${run.id}/agents` : null) ?? [];
  const progress = progressOf(tasks, tasks.find((task) => task.parentId === null)?.id ?? null);
  return (
    <article class={`task-run ${open ? 'open' : ''}`}>
      <button type="button" class="task-run-head" onClick={onOpen} aria-expanded={open}>
        <StatusPill status={run.status} />
        <span class="task-run-title"><strong class="clamp1">{run.title}</strong><small class="muted">{run.currentActivity ?? ''} · {relTime(run.updatedAt, now)} · Priorität {run.priority}</small></span>
        <span class="task-run-progress">{progress.total ? `${progress.done}/${progress.total}` : '–'}</span>
        <Icon name="down" size={15} class={`ev-chev ${open ? 'open' : ''}`} />
      </button>
      {progress.ratio != null ? <Meter ratio={progress.ratio} tone="ok" /> : null}
      {open ? <div class="task-run-body"><div class="row-between"><RunControls run={run} now={now} />{run.chatId ? <Button size="sm" variant="ghost" icon="chat" onClick={() => navigate('chat', run.chatId!)}>Im Chat öffnen</Button> : null}</div><TasksPanel tasks={tasks} agents={agents} /></div> : null}
    </article>
  );
}
export function TasksView({ runId }: { runId: string | null }) {
  const [filter, setFilter] = useState<'active' | 'all' | 'done' | 'failed'>('active');
  const [open, setOpen] = useState<string | null>(runId);
  if (!cloud.value) return <div class="content"><PageHeader title="Agenten" /><AgentTabs current="tasks" /><CloudOnly /></div>;
  const list = runs.value.filter((run) => !run.chatRelay).filter((run) => filter === 'all' || (filter === 'active' ? ['running', 'waiting', 'ready', 'paused', 'pending'].includes(run.status) : filter === 'done' ? run.status === 'completed' : ['failed', 'cancelled'].includes(run.status))).sort((a, b) => a.priority - b.priority || b.updatedAt.localeCompare(a.updatedAt));
  return (
    <div class="content">
      <PageHeader title="Agenten" actions={<Button variant="primary" icon="compose" onClick={() => navigate('chat')}>Neuer Auftrag</Button>}>Alles, woran deine Agenten arbeiten.</PageHeader>
      <AgentTabs current="tasks" />
      <Tabs value={filter} onChange={setFilter} tabs={[{ id: 'active', label: 'Aktiv', count: runs.value.filter((run) => !run.chatRelay).filter((run) => ['running', 'waiting', 'ready', 'paused'].includes(run.status)).length }, { id: 'all', label: 'Alle' }, { id: 'done', label: 'Erledigt' }, { id: 'failed', label: 'Fehler/abgebrochen' }]} />
      {list.length ? <div class="task-runs">{list.map((run) => <RunTaskCard key={run.id} run={run} open={open === run.id} onOpen={() => setOpen(open === run.id ? null : run.id)} />)}</div> : <Empty icon="tasks" title="Keine Aufträge in dieser Ansicht" />}
    </div>
  );
}

// ─────────── Tools ───────────
export function ToolsView() {
  const now = useNow(30_000);
  const latest = workers.value.find((worker) => (worker as unknown as { tools?: Record<string, string | null> }).tools) as (typeof workers.value)[number] & { tools?: Record<string, string | null>; capabilities?: Record<string, unknown> } | undefined;
  const categories = [...new Set(TOOL_SPECS.map((spec) => spec.category))] as ToolCategory[];
  return (
    <div class="content">
      <PageHeader title="Tools">Was deine Agenten können – Verfügbarkeit laut letztem Worker.</PageHeader>
      <Card title="Ausführungsumgebung">
        {latest ? <dl class="kv small">
          <dt>Worker</dt><dd>{latest.label} · {relTime(latest.heartbeatAt, now)}</dd>
          {Object.entries(latest.capabilities ?? {}).map(([key, value]) => <><dt key={`${key}-k`}>{key}</dt><dd key={`${key}-v`}>{value === null || value === false ? <span class="muted">nicht verfügbar</span> : String(value)}</dd></>)}
        </dl> : <p class="muted">Noch kein Worker gemeldet – Verfügbarkeit wird nach dem ersten Worker-Start angezeigt.</p>}
      </Card>
      {categories.map((category) => (
        <Card key={category} title={<span class="row-gap"><Icon name={TOOL_ICON[category] ?? 'tool'} size={17} /> {CATEGORY_LABEL[category]}</span>}>
          <div class="tool-list">{TOOL_SPECS.filter((spec) => spec.category === category).map((spec) => {
            const availability = latest?.tools?.[spec.name];
            return (
              <div key={spec.name} class="tool-row">
                <div><strong>{spec.label}</strong> <code class="small">{spec.name}</code><p class="muted small">{spec.description}</p></div>
                <div class="tag-row">
                  <Pill tone={spec.permission === 'external' ? 'red' : spec.permission === 'execute' ? 'amber' : spec.permission === 'write' ? 'blue' : 'neutral'}>{({ read: 'lesen', write: 'schreiben', execute: 'ausführen', network: 'Netzwerk', external: 'Außenwirkung' })[spec.permission]}</Pill>
                  {spec.requiresApproval ? <Pill tone="amber"><Icon name="shield" size={11} /> Freigabe</Pill> : null}
                  {latest ? (availability === null || availability === undefined ? <Pill tone="green" dot>verfügbar</Pill> : <Pill tone="neutral" dot>{availability}</Pill>) : <Pill>unbekannt</Pill>}
                </div>
              </div>
            );
          })}</div>
        </Card>
      ))}
      {PLANNED_TOOLS.length ? <Card title="Geplant (noch nicht verfügbar)"><div class="tag-row">{PLANNED_TOOLS.map((name) => <Pill key={name}>{name}</Pill>)}</div><p class="muted small">Diese Werkzeuge sind in der Architektur vorgesehen, aber nicht implementiert und werden Agenten daher nicht angeboten.</p></Card> : null}
    </div>
  );
}

// ─────────── Dateien ───────────
function RepoBrowser() {
  const setup = effectiveSettings.value.github;
  const projectRepos = projects.value.filter((project) => project.repo).map((project) => project.repo!);
  const repos = [...(setup ? [{ owner: setup.owner, name: setup.repo, defaultBranch: setup.defaultBranch }] : []), ...projectRepos].filter((repo, index, list) => list.findIndex((other) => other.owner === repo.owner && other.name === repo.name) === index);
  const [repoKey, setRepoKey] = useState(repos[0] ? `${repos[0].owner}/${repos[0].name}` : '');
  const [ref, setRef] = useState('');
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<Array<{ name: string; path: string; type: 'file' | 'dir'; size: number }> | null>(null);
  const [file, setFile] = useState<{ path: string; content: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const client = githubClient();
  const repo = repos.find((item) => `${item.owner}/${item.name}` === repoKey);
  const load = async (next: string) => {
    if (!client || !repo) return;
    setError(null); setPath(next);
    try { setEntries((await client.listDir(repo.owner, repo.name, next, ref || undefined)).sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name))); }
    catch (err) { setError(errorMessage(err)); setEntries([]); }
  };
  const branches = runs.value.filter((run) => run.repo && `${run.repo.owner}/${run.repo.name}` === repoKey).map((run) => run.repo!.workBranch).filter((value, index, list) => list.indexOf(value) === index).slice(0, 12);
  if (!client) return <p class="muted">Tresor entsperren und GitHub verbinden, um Repository-Dateien zu durchsuchen.</p>;
  if (!repos.length) return <p class="muted">Kein Repository eingerichtet.</p>;
  return (
    <div class="stack">
      <div class="row-wrap">
        <select value={repoKey} onChange={(event) => { setRepoKey((event.target as HTMLSelectElement).value); setEntries(null); }} aria-label="Repository">{repos.map((item) => <option key={`${item.owner}/${item.name}`}>{item.owner}/{item.name}</option>)}</select>
        <select value={ref} onChange={(event) => { setRef((event.target as HTMLSelectElement).value); setEntries(null); }} aria-label="Branch"><option value="">Standard-Branch</option>{branches.map((branch) => <option key={branch} value={branch}>{branch}</option>)}<option value="agentix-artifacts">agentix-artifacts (Ergebnisse)</option></select>
        <Button onClick={() => void load('')}>Öffnen</Button>
      </div>
      {error ? <p class="run-note error">{error}</p> : null}
      {entries ? (
        <ul class="file-list">
          {path ? <li><button type="button" class="file-row" onClick={() => void load(path.split('/').slice(0, -1).join('/'))}><Icon name="folder" size={15} /><span class="file-path">..</span></button></li> : null}
          {entries.map((entry) => <li key={entry.path}><button type="button" class="file-row" onClick={async () => { if (entry.type === 'dir') void load(entry.path); else { const data = await client.getFile(repo!.owner, repo!.name, entry.path, ref || undefined); if (data) setFile({ path: entry.path, content: data.content }); } }}><Icon name={entry.type === 'dir' ? 'folder' : 'file'} size={15} /><span class="file-path">{entry.name}</span>{entry.type === 'file' ? <span class="muted small">{(entry.size / 1024).toFixed(1)} KB</span> : null}</button></li>)}
        </ul>
      ) : null}
      <Sheet open={Boolean(file)} title={file?.path ?? ''} onClose={() => setFile(null)} wide>{file ? <pre class="ev-output">{file.content.slice(0, 300_000)}</pre> : null}</Sheet>
    </div>
  );
}
function RunFiles({ run }: { run: Run }) {
  const events = useQuery<{ events: AgentEvent[] }>(`runs/${run.id}/events`, { orderBy: ['seq', 'asc'] });
  const flat = useMemo(() => (events ?? []).flatMap((batch) => batch.events), [events]);
  const files = fileActivity(flat);
  const data = useRunData(run.id, false);
  const [file, setFile] = useState<string | null>(null);
  if (!files.length) return null;
  return (
    <Card title={<span class="clamp1">{run.title}</span>} actions={<span class="muted small">{files.length} Dateien</span>}>
      <ul class="file-list">{files.slice(0, 40).map((entry) => <li key={entry.path}><button type="button" class="file-row" onClick={() => setFile(entry.path)}><Icon name="file" size={15} /><span class="file-path">{entry.path}</span><span class="file-ops">{entry.ops.map((op) => <Pill key={op}>{op}</Pill>)}</span></button></li>)}</ul>
      <Sheet open={Boolean(file)} title="Datei" onClose={() => setFile(null)} wide>{file ? <FileDetail path={file} events={flat} artifacts={data.artifacts} run={run} /> : null}</Sheet>
    </Card>
  );
}
export function FilesView() {
  const [tab, setTab] = useState<'activity' | 'repo'>('activity');
  return (
    <div class="content">
      <PageHeader title="Dateien">Alles, was Agenten gelesen und geändert haben – mit Diff.</PageHeader>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'activity', label: 'Agenten-Aktivität' }, { id: 'repo', label: 'Repository' }]} />
      {tab === 'activity' ? (cloud.value ? (runs.value.length ? runs.value.slice(0, 10).map((run) => <RunFiles key={run.id} run={run} />) : <Empty icon="file" title="Noch keine Dateiaktivität" />) : <CloudOnly />) : <RepoBrowser />}
    </div>
  );
}

// ─────────── Automatisierungen ───────────
export function AutomationsView() {
  const all = useQuery<Automation & { workflow?: unknown }>(cloud.value ? 'automations' : null) ?? [];
  const automations = all.filter((auto) => !auto.workflow) as Automation[];
  const workflows = all.filter((auto) => auto.workflow) as unknown as WorkflowDoc[];
  const [flow, setFlow] = useState<WorkflowDoc | null>(null);
  const [gallery, setGallery] = useState(false);
  const setup = effectiveSettings.value.github;
  const [editing, setEditing] = useState<Automation | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, dialog } = useConfirm();
  if (!cloud.value) return <div class="content"><PageHeader title="Automatisierungen" /><CloudOnly /></div>;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const newAutomation = (): Automation => { const now = new Date().toISOString(); return { id: makeId('auto'), title: '', prompt: '', modes: ['autonomous'], projectId: null, schedule: { kind: 'daily', time: '07:00', timeZone }, enabled: true, nextRunAt: null, lastRunAt: null, lastRunId: null, createdAt: now, updatedAt: now }; };
  const setCron = async (cron: string | null) => {
    const client = githubClient();
    if (!setup?.installedAt || !client) { toast('Cloud-Worker und entsperrter Tresor erforderlich.', 'error'); return; }
    setBusy(true);
    try {
      await (client as GitHub).putFile(setup.owner, setup.repo, `.github/workflows/${WORKFLOW_FILE}`, workerWorkflow({ providerSecrets: setup.secrets, cron, sandbox: setup.sandbox }), cron ? `agentix: Zeitplan-Wächter (${cron})` : 'agentix: Zeitplan-Wächter deaktiviert', setup.defaultBranch);
      await saveSettings({ github: { ...setup, cron } });
      toast(cron ? 'Zeitplan-Wächter aktiv.' : 'Zeitplan-Wächter deaktiviert.', 'success');
    } catch (error) { toast(errorMessage(error), 'error'); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!editing?.title.trim() || !editing.prompt.trim()) { toast('Titel und Auftrag eingeben.', 'error'); return; }
    const next = { ...editing, nextRunAt: nextOccurrence(editing.schedule, new Date()).toISOString(), updatedAt: new Date().toISOString() };
    await db.value!.set(`automations/${next.id}`, next as unknown as Record<string, unknown>);
    setEditing(null);
    if (!setup?.cron) toast('Gespeichert. Aktiviere den Zeitplan-Wächter, damit Termine auch ohne geöffnete App ausgeführt werden.', 'info');
  };
  const schedule = editing?.schedule as Schedule | undefined;
  return (
    <div class="content">
      <PageHeader title="Automatisierungen" actions={<div class="row-gap"><Button variant="primary" icon="plus" onClick={() => setGallery(true)}>Automation</Button><Button variant="ghost" icon="repeat" onClick={() => setEditing(newAutomation())}>Wiederkehrender Auftrag</Button></div>}>Abläufe mit Bedingungen, Smart Home, Freigaben und Agenten – oder einfach wiederkehrende Aufträge.</PageHeader>
      {workflows.map((doc) => <WorkflowCard key={doc.id} doc={doc} onEdit={() => setFlow(doc)} />)}
      <Sheet open={gallery} title="Neue Automation" onClose={() => setGallery(false)} wide><TemplateGallery onPick={(doc) => { setGallery(false); setFlow(doc); }} /></Sheet>
      {flow ? <WorkflowEditor key={flow.id} value={flow} onClose={() => setFlow(null)} /> : null}
      <Card title="Zeitplan-Wächter (GitHub Actions schedule)">
        <p class="muted small">Startet in festen Abständen einen kurzen Worker-Lauf, der fällige Automatisierungen anlegt, wartende Aufträge nach einem Limit-Reset und abgestürzte Läufe fortsetzt. Für öffentliche Repositories kostenlos; GitHub deaktiviert Zeitpläne in öffentlichen Repos nach 60 Tagen ohne Repository-Aktivität.</p>
        <div class="row-wrap">
          <Pill tone={setup?.cron ? 'green' : 'neutral'} dot>{setup?.cron ? `aktiv: ${setup.cron}` : 'aus'}</Pill>
          <select disabled={busy} value={setup?.cron ?? ''} onChange={(event) => void setCron((event.target as HTMLSelectElement).value || null)} aria-label="Intervall"><option value="">aus</option><option value="17 * * * *">stündlich</option><option value="17 */3 * * *">alle 3 h</option><option value="17 */6 * * *">alle 6 h</option><option value="17 5 * * *">täglich 05:17 UTC</option></select>
        </div>
      </Card>
      {automations.length ? automations.map((auto) => (
        <Card key={auto.id} title={auto.title} actions={<div class="row-gap"><Toggle checked={auto.enabled} label="" onChange={(value) => void db.value!.update(`automations/${auto.id}`, { enabled: value, nextRunAt: value ? nextOccurrence(auto.schedule, new Date()).toISOString() : auto.nextRunAt })} /><Button size="sm" variant="ghost" onClick={() => setEditing(auto)}>Bearbeiten</Button></div>}>
          <p class="muted small clamp2">{auto.prompt}</p>
          <div class="tag-row"><Pill><Icon name="repeat" size={11} /> {describeSchedule(auto.schedule)}</Pill>{auto.nextRunAt && auto.enabled ? <Pill tone="blue">nächster Termin {new Date(auto.nextRunAt).toLocaleString('de-DE')}</Pill> : null}{auto.lastRunId ? <button type="button" class="chip" onClick={() => navigate('tasks', auto.lastRunId!)}>letzter Lauf {relTime(auto.lastRunAt)}</button> : null}{auto.modes.map((mode) => <Pill key={mode}>{MODES.find((item) => item.id === mode)?.label}</Pill>)}</div>
        </Card>
      )) : workflows.length ? null : <Empty icon="repeat" title="Keine Automatisierungen">Beispiel: „Prüfe jeden Morgen die offenen Issues und fasse sie zusammen.“</Empty>}
      <Sheet open={Boolean(editing)} title="Automatisierung" onClose={() => setEditing(null)}>
        {editing && schedule ? (
          <div class="stack">
            <Field label="Titel"><input value={editing.title} onInput={(event) => setEditing({ ...editing, title: (event.target as HTMLInputElement).value })} /></Field>
            <Field label="Auftrag"><textarea rows={4} value={editing.prompt} onInput={(event) => setEditing({ ...editing, prompt: (event.target as HTMLTextAreaElement).value })} /></Field>
            <Field label="Rhythmus"><select value={schedule.kind} onChange={(event) => { const kind = (event.target as HTMLSelectElement).value; setEditing({ ...editing, schedule: kind === 'interval' ? { kind: 'interval', hours: 6 } : kind === 'weekly' ? { kind: 'weekly', weekday: 1, time: '07:00', timeZone } : { kind: 'daily', time: '07:00', timeZone } }); }}><option value="daily">täglich</option><option value="weekly">wöchentlich</option><option value="interval">alle n Stunden</option></select></Field>
            {schedule.kind === 'interval' ? <Field label="Stunden"><input type="number" min={1} max={168} value={schedule.hours} onInput={(event) => setEditing({ ...editing, schedule: { kind: 'interval', hours: Number((event.target as HTMLInputElement).value) } })} /></Field> : null}
            {schedule.kind !== 'interval' ? <Field label={`Uhrzeit (${schedule.timeZone})`}><input type="time" value={schedule.time} onInput={(event) => setEditing({ ...editing, schedule: { ...schedule, time: (event.target as HTMLInputElement).value } as Schedule })} /></Field> : null}
            {schedule.kind === 'weekly' ? <Field label="Wochentag"><select value={schedule.weekday} onChange={(event) => setEditing({ ...editing, schedule: { ...schedule, weekday: Number((event.target as HTMLSelectElement).value) } })}>{['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'].map((day, index) => <option key={day} value={index}>{day}</option>)}</select></Field> : null}
            <Field label="Projekt"><select value={editing.projectId ?? ''} onChange={(event) => setEditing({ ...editing, projectId: (event.target as HTMLSelectElement).value || null })}><option value="">kein Projekt</option>{projects.value.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></Field>
            <div class="chip-row">{MODES.map((mode) => <button type="button" key={mode.id} class={`chip ${editing.modes.includes(mode.id) ? 'active' : ''}`} onClick={() => setEditing({ ...editing, modes: editing.modes.includes(mode.id) ? editing.modes.filter((id) => id !== mode.id) : [...editing.modes, mode.id as ModeId] })}>{mode.label}</button>)}</div>
            <p class="muted small">Nächster Termin: {(() => { try { return nextOccurrence(schedule, new Date()).toLocaleString('de-DE'); } catch { return 'ungültig'; } })()}</p>
            <div class="sheet-actions">{automations.some((auto) => auto.id === editing.id) ? <Button variant="danger" icon="trash" onClick={async () => { if (await ask('Automatisierung löschen?', 'Bereits angelegte Aufträge bleiben erhalten.', 'Löschen', true)) { await db.value!.delete(`automations/${editing.id}`); setEditing(null); } }}>Löschen</Button> : null}<Button variant="primary" onClick={() => void save()}>Speichern</Button></div>
          </div>
        ) : null}
      </Sheet>
      {dialog}
      <p class="muted small">Worker-Budget pro Tag: {formatDuration(effectiveSettings.value.workerBudget.maxRuntimeMinPerDay * 60_000)} · Provider: {providers.value.length}</p>
    </div>
  );
}

export { Timeline };
