import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { checkModeSupport, MODES } from '../../core/modes';
import type { ResourceSnapshot } from '../../core/resources/model';
import { workerSnapshots } from '../../core/resources/worker';
import { TOOL_SPECS } from '../../core/tools/spec';
import type { Chat, ChatMessage, ModeId, Run } from '../../core/types';
import { formatDuration, formatNumber, makeId } from '../../core/util';
import { navigate, relTime, useMedia, useNow, useQuery } from '../hooks';
import { chooseChatModel, sendDirectMessage, type StreamState } from '../services/chat';
import { startAgentRun } from '../services/runs';
import { chats, cloud, db, effectiveSettings, models, projects, resources, runs, secrets, toast, usage, workers } from '../state';
import { Icon } from '../ui/icons';
import { Markdown } from '../ui/markdown';
import { Button, IconButton, Meter, Pill, QualityBadge, Sheet, Toggle } from '../ui/primitives';
import { RunCard, WorkspacePanel, type WorkspaceTab } from './run';

const SUGGESTIONS = [
  { icon: 'code', title: 'Repository verbessern', text: 'Analysiere mein Repository, finde die drei wichtigsten Schwachstellen und behebe sie mit Tests.', agent: true, modes: ['coding', 'planning'] as ModeId[] },
  { icon: 'search', title: 'Tiefenrecherche', text: 'Recherchiere aktuelle kostenlose Cloud-GPU-Angebote, vergleiche sie mit Quellen und schreibe einen Bericht.', agent: true, modes: ['deep-research'] as ModeId[] },
  { icon: 'cube', title: 'Blender-Szene rendern', text: 'Erstelle mit Blender eine einfache Studio-Szene mit drei Objekten und rendere ein Vorschaubild.', agent: true, modes: ['autonomous'] as ModeId[] },
  { icon: 'chat', title: 'Idee sortieren', text: 'Hilf mir, eine Idee in konkrete nächste Schritte zu übersetzen.', agent: false, modes: [] as ModeId[] },
];

async function ensureChat(chatId: string | null, title: string, projectId: string | null): Promise<string> {
  if (chatId) return chatId;
  const id = makeId('chat'); const now = new Date().toISOString();
  const chat: Chat = { id, title: title.slice(0, 80) || 'Neues Gespräch', projectId, archived: false, lastMessageAt: now, createdAt: now, updatedAt: now };
  await db.value!.set(`chats/${id}`, chat as unknown as Record<string, unknown>);
  navigate('chat', id);
  return id;
}

function useStickToBottom(dep: unknown, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const onScroll = () => { const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120; stick.current = near; setAway(!near); };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);
  useLayoutEffect(() => { const el = ref.current; if (!el) return; if (!enabled) { el.scrollTop = 0; stick.current = true; setAway(false); return; } if (stick.current) el.scrollTop = el.scrollHeight; }, [dep, enabled]);
  return { ref, away: enabled && away, jump: () => { const el = ref.current; if (el) { stick.current = true; el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); } } };
}

function MessageView({ message, run, onWorkspace, onFile }: { message: ChatMessage; run: Run | null; onWorkspace: (run: Run) => void; onFile: (run: Run, path: string) => void }) {
  const [copied, setCopied] = useState(false);
  if (message.role === 'user') {
    return (
      <div class="msg msg-user">
        <div class="bubble">{message.text}</div>
        {run ? <RunCard run={run} onOpenWorkspace={() => onWorkspace(run)} onOpenFile={(path) => onFile(run, path)} /> : message.runId ? <div class="run-note"><Icon name="info" size={14} /> Auftrag wird geladen…</div> : null}
      </div>
    );
  }
  return (
    <div class={`msg msg-assistant ${message.status === 'error' || message.status === 'blocked' ? 'msg-error' : ''}`}>
      <div class="msg-avatar" aria-hidden="true"><Icon name="sparkle" size={16} /></div>
      <div class="msg-body">
        {message.text ? <Markdown text={message.text} /> : null}
        {message.error ? <div class="run-note error"><Icon name="alert" size={15} /> {message.error}</div> : null}
        <div class="msg-meta">
          {message.model ? <span>{message.model}</span> : null}
          {message.usage ? <span>{formatNumber(message.usage.inputTokens)} → {formatNumber(message.usage.outputTokens)} Tokens</span> : null}
          {message.runId ? <span>Agentenergebnis</span> : null}
          {message.text ? <button type="button" class="link small" onClick={() => void navigator.clipboard.writeText(message.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{copied ? 'Kopiert' : 'Kopieren'}</button> : null}
        </div>
      </div>
    </div>
  );
}

/** Kompakte Limit-Anzeige direkt im Chat (aufklappbares Panel). */
function LimitButton({ modelKey }: { modelKey: string | null }) {
  const [open, setOpen] = useState(false);
  const now = useNow(10_000);
  const [snapshots, setSnapshots] = useState<ResourceSnapshot[]>([]);
  const model = models.value.find((item) => item.id === modelKey) ?? null;
  useEffect(() => { if (!model) { setSnapshots([]); return; } let alive = true; void resources.snapshots(model.providerId, model.modelId, undefined, true).then((value) => alive && setSnapshots(value)); return () => { alive = false; }; }, [model?.id, open, usage.value]);
  const worst = snapshots.reduce<number | null>((max, snapshot) => (snapshot.ratio != null ? Math.max(max ?? 0, snapshot.ratio) : max), null);
  const onlineWorkers = workers.value.filter((worker) => worker.status !== 'offline' && now - Date.parse(worker.heartbeatAt) < 5 * 60_000);
  const activeRuns = runs.value.filter((run) => ['running', 'waiting', 'ready'].includes(run.status));
  const todayTokens = usage.value.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0);
  const warnings = snapshots.filter((snapshot) => ['warn', 'critical', 'blocked', 'exhausted'].includes(snapshot.status));
  const thresholds = effectiveSettings.value.resourceProtection.thresholds;
  return (
    <>
      <button type="button" class={`limit-btn ${worst != null && worst >= thresholds.warn ? 'warn' : ''}`} onClick={() => setOpen(true)} aria-label="Ressourcen und Limits">
        <Icon name="gauge" size={15} /><span>{model ? model.label.split('/').pop() : 'Auto'}</span>{worst != null ? <i style={{ width: `${Math.min(100, worst * 100)}%` }} /> : null}
      </button>
      <Sheet open={open} title="Limits & Ressourcen" onClose={() => setOpen(false)}>
        <div class="limit-panel">
          <section><h3>Aktuelles Modell</h3><p><strong>{model?.label ?? 'Automatische Auswahl'}</strong>{model ? <span class="muted"> · {model.providerId}</span> : null}</p>
            {snapshots.length ? snapshots.map((snapshot) => (
              <div class="res-row" key={snapshot.resourceId}><span>{snapshot.label}</span><strong>{snapshot.limit != null ? `${formatNumber(snapshot.used)} / ${formatNumber(snapshot.limit)}` : `${formatNumber(snapshot.used)} genutzt · Limit UNKNOWN`}</strong><QualityBadge quality={snapshot.quality} /><Meter ratio={snapshot.ratio} />{snapshot.resetAt ? <small class="muted">Reset {relTime(snapshot.resetAt, now)}</small> : null}</div>
            )) : <p class="muted small">Für dieses Modell liegen noch keine Kontingentdaten vor (UNKNOWN).</p>}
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

function ModesSheet({ open, onClose, modes, setModes, agent, setAgent }: { open: boolean; onClose: () => void; modes: ModeId[]; setModes: (modes: ModeId[]) => void; agent: boolean; setAgent: (value: boolean) => void }) {
  return (
    <Sheet open={open} title="Arbeitsmodus" onClose={onClose}>
      <Toggle checked={agent} onChange={setAgent} label="Agentenmodus (Cloud-Worker)" description="Der Auftrag wird dauerhaft gespeichert und von einem Cloud-Worker mit echten Werkzeugen bearbeitet – auch wenn du die App schließt." />
      <div class="mode-list">
        {MODES.map((mode) => {
          const active = modes.includes(mode.id);
          return (
            <button type="button" key={mode.id} class={`mode-item ${active ? 'active' : ''}`} onClick={() => { setModes(active ? modes.filter((id) => id !== mode.id) : [...modes, mode.id]); if (!active && mode.effects.requiredTools.length) setAgent(true); }} aria-pressed={active}>
              <strong>{mode.label}</strong><small>{mode.description}</small>
              {mode.effects.requiredTools.length ? <span class="muted small">Benötigt den Agentenmodus (Werkzeuge: {mode.effects.requiredTools.join(', ')})</span> : null}
            </button>
          );
        })}
      </div>
      <div class="sheet-actions"><Button variant="primary" onClick={onClose}>Fertig</Button></div>
    </Sheet>
  );
}

export function ChatView({ chatId }: { chatId: string | null }) {
  const chat = chats.value.find((item) => item.id === chatId) ?? null;
  const messages = useQuery<ChatMessage>(chatId ? `chats/${chatId}/messages` : null, { orderBy: ['createdAt', 'asc'], limit: 400 });
  const chatRuns = useMemo(() => runs.value.filter((run) => run.chatId === chatId), [runs.value, chatId]);
  const [text, setText] = useState('');
  const [agent, setAgent] = useState(false);
  const [modes, setModes] = useState<ModeId[]>([]);
  const [modesOpen, setModesOpen] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(chat?.projectId ?? null);
  const [stream, setStream] = useState<StreamState | null>(null);
  const [busy, setBusy] = useState(false);
  const [preferred, setPreferred] = useState<string | null>(effectiveSettings.value.defaultChatModel);
  const [chatModel, setChatModel] = useState<string | null>(null);
  const [workspaceRun, setWorkspaceRun] = useState<string | null>(null);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('activity');
  const [mobileWorkspace, setMobileWorkspace] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const desktop = useMedia('(min-width: 1100px)');
  const touch = useMedia('(pointer: coarse)');


  useEffect(() => { setProjectId(chat?.projectId ?? null); setWorkspaceRun(null); setStream(null); }, [chatId]);
  useEffect(() => { void chooseChatModel(preferred).then((route) => setChatModel(route.chosen?.id ?? null)); }, [preferred, models.value, secrets.value]);
  useLayoutEffect(() => { const el = input.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 220)}px`; } }, [text]);
  const activeRun = chatRuns.find((run) => run.id === workspaceRun) ?? [...chatRuns].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  const visibleMessages = (messages ?? []).filter((message) => !(message.runId && message.role === 'assistant' && chatRuns.find((run) => run.id === message.runId)?.status !== 'completed'));

  const agentModel = useMemo(() => models.value.filter((model) => model.enabled && model.capabilities.includes('tools')).sort((a, b) => b.qualityTier - a.qualityTier)[0] ?? null, [models.value]);
  const modeIssues = agent && modes.length ? checkModeSupport(modes, agentModel, TOOL_SPECS.map((tool) => tool.name), { reasoningSupported: Boolean(agentModel?.capabilities.includes('reasoning')) }) : [];

  const send = async (override?: { text: string; agent: boolean; modes: ModeId[] }) => {
    const prompt = (override?.text ?? text).trim();
    const useAgent = override?.agent ?? agent; const useModes = override?.modes ?? modes;
    if (!prompt || busy) return;
    setBusy(true); setText('');
    try {
      const id = await ensureChat(chatId, prompt.split('\n')[0], projectId);
      if (useAgent) {
        const { run } = await startAgentRun({ chatId: id, prompt, modes: useModes, projectId, preferredModel: effectiveSettings.value.defaultAgentModel });
        setWorkspaceRun(run.id);
      } else {
        abort.current = new AbortController();
        await sendDirectMessage(id, messages ?? [], prompt, preferred, setStream, abort.current.signal);
        setStream(null);
      }
    } catch (error) { toast(error instanceof Error ? error.message : String(error), 'error'); setText(prompt); }
    finally { setBusy(false); abort.current = null; }
  };

  const openWorkspace = (run: Run) => { setWorkspaceRun(run.id); if (!desktop) setMobileWorkspace(true); };
  const empty = !chatId || (messages && !messages.length && !stream);
  const { ref: scrollRef, jump, away } = useStickToBottom(`${chatId}:${messages?.length}:${stream?.text.length}:${chatRuns.map((run) => run.updatedAt).join()}`, !empty);

  return (
    <div class={`chat-layout ${desktop && activeRun ? 'with-workspace' : ''}`}>
      <section class="chat-main">
        <div class="chat-scroll" ref={scrollRef}>
          {empty ? (
            <div class="welcome">
              <div class="welcome-mark" aria-hidden="true"><Icon name="sparkle" size={28} /></div>
              <h1>Was möchtest du <em>angehen?</em></h1>
              <p class="lede">Frag direkt oder übergib einen Auftrag an deine Cloud-Agenten. Sie planen, arbeiten mit echten Werkzeugen, sichern Checkpoints und setzen nach Unterbrechungen fort – ohne laufenden PC.</p>
              {!cloud.value ? <div class="run-note"><Icon name="cloud" size={15} /> Melde dich an, um Agentenaufträge in der Cloud zu speichern. Ohne Anmeldung bleibt alles lokal auf diesem Gerät.</div> : null}
              {cloud.value && !effectiveSettings.value.github?.installedAt ? <div class="run-note"><Icon name="settings" size={15} /> Für Agentenaufträge fehlt noch ein Cloud-Worker. <button type="button" class="link" onClick={() => navigate('setup')}>Einrichtung öffnen</button></div> : null}
              <div class="suggestions">{SUGGESTIONS.map((item) => (
                <button type="button" key={item.title} class="suggestion" onClick={() => { if (item.agent && !cloud.value) { setText(item.text); return; } void send({ text: item.text, agent: item.agent, modes: item.modes }); }}>
                  <Icon name={item.icon} size={18} /><strong>{item.title}</strong><small>{item.text}</small>{item.agent ? <Pill tone="violet">Agent</Pill> : null}
                </button>
              ))}</div>
            </div>
          ) : (
            <div class="messages">
              {messages === undefined ? <p class="muted center">Lädt…</p> : null}
              {visibleMessages.map((message) => <MessageView key={message.id} message={message} run={message.role === 'user' && message.runId ? chatRuns.find((run) => run.id === message.runId) ?? null : null} onWorkspace={openWorkspace} onFile={(run) => openWorkspace(run)} />)}
              {stream ? (
                <div class="msg msg-assistant streaming">
                  <div class="msg-avatar" aria-hidden="true"><Icon name="sparkle" size={16} /></div>
                  <div class="msg-body">{stream.text ? <Markdown text={stream.text} /> : <div class="thinking"><span /><span /><span /> <small>{stream.model?.label ?? 'Modell'} antwortet…</small></div>}{stream.error ? <div class="run-note error">{stream.error}</div> : null}</div>
                </div>
              ) : null}
            </div>
          )}
        </div>
        {away ? <button type="button" class="jump-btn" onClick={jump} aria-label="Zum Ende springen"><Icon name="down" size={16} /></button> : null}
        <form class="composer-wrap" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          {!desktop && activeRun ? <button type="button" class="workspace-bar" onClick={() => setMobileWorkspace(true)}><span class={`run-orb ${activeRun.status}`} /><span class="clamp1">{activeRun.currentActivity || activeRun.title}</span><strong>Arbeitsbereich</strong><Icon name="chevron" size={14} /></button> : null}
          {modeIssues.length ? <div class="mode-issues">{modeIssues.map((issue) => <div key={issue.mode + issue.message} class={`run-note ${issue.severity === 'blocking' ? 'error' : ''}`}><Icon name="alert" size={14} /> {MODES.find((mode) => mode.id === issue.mode)?.label}: {issue.message}</div>)}</div> : null}
          <div class={`composer ${agent ? 'agent' : ''}`}>
            {agent || modes.length ? <div class="composer-chips">{agent ? <Pill tone="violet" dot>Agent</Pill> : null}{modes.map((id) => <button type="button" key={id} class="chip active" onClick={() => setModes(modes.filter((mode) => mode !== id))}>{MODES.find((mode) => mode.id === id)?.label} <Icon name="close" size={11} /></button>)}</div> : null}
            <textarea ref={input} value={text} rows={1} enterkeyhint={touch ? 'enter' : 'send'} placeholder={agent ? 'Beschreibe den Auftrag für deine Agenten…' : 'Schreib eine Nachricht…'} aria-label="Nachricht"
              onInput={(event) => setText((event.target as HTMLTextAreaElement).value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !touch && !event.isComposing) { event.preventDefault(); void send(); } }} />
            <div class="composer-bar">
              <div class="composer-left">
                <IconButton icon="layers" label="Arbeitsmodus wählen" class={agent || modes.length ? 'active' : ''} onClick={() => setModesOpen(true)} />
                <select class="project-select" value={projectId ?? ''} onChange={(event) => setProjectId((event.target as HTMLSelectElement).value || null)} aria-label="Projekt">
                  <option value="">Kein Projekt</option>{projects.value.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
                {!agent ? <select class="model-select" value={preferred ?? ''} onChange={(event) => setPreferred((event.target as HTMLSelectElement).value || null)} aria-label="Modell">
                  <option value="">Modell automatisch</option>{models.value.filter((model) => model.enabled && model.costClass !== 'paid').map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                </select> : null}
                <LimitButton modelKey={agent ? agentModel?.id ?? null : chatModel} />
              </div>
              {stream && !stream.done ? <IconButton icon="stop" label="Antwort stoppen" class="send stop" onClick={() => abort.current?.abort()} /> : <button type="submit" class="send" disabled={!text.trim() || busy} aria-label="Senden"><Icon name="send" size={18} /></button>}
            </div>
          </div>
          <p class="composer-foot">{agent ? 'Agentenaufträge laufen im Cloud-Worker und werden dauerhaft gespeichert. Destruktive Aktionen brauchen deine Freigabe.' : 'KI kann Fehler machen. Im Zero-Cost-Modus werden nur kostenlose Modelle verwendet.'}</p>
        </form>
      </section>
      {desktop && activeRun ? <aside class="workspace-pane"><WorkspacePanel run={activeRun} tab={workspaceTab} onTab={setWorkspaceTab} /></aside> : null}
      <Sheet open={!desktop && mobileWorkspace && Boolean(activeRun)} title="Arbeitsbereich" onClose={() => setMobileWorkspace(false)} wide>{activeRun ? <WorkspacePanel run={activeRun} tab={workspaceTab} onTab={setWorkspaceTab} /> : null}</Sheet>
      <ModesSheet open={modesOpen} onClose={() => setModesOpen(false)} modes={modes} setModes={setModes} agent={agent} setAgent={(value) => { if (value && !cloud.value) { toast('Agentenaufträge brauchen die Cloud-Anmeldung.', 'error'); return; } setAgent(value); }} />
    </div>
  );
}
