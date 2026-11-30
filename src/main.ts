import './style.css';
import { makeId, now, type Chat, type Message, type Project, type Task, type TaskStatus } from './types';
import { exportWorkspace, getSyncStatus, getWorkspace, replaceWorkspace, saveWorkspace, subscribe, switchWorkspace } from './store';
import { currentUser, firebaseConfigured, login, logout, observeAuth } from './firebase';
import { runAgentTask } from './agent';
import { chatWithModel, clearPairing, deleteOllamaModel, getOllamaModels, getProviders, getWorkerStatus, installOllamaModel, listProviderModels, pairWorker, removeProvider, saveProvider, searchHuggingFace, testOllamaModel, testProvider, unloadOllamaModel, updateProvider, workerPaired, type WorkerProvider, type WorkerStatus } from './workerClient';

const appRoot = document.querySelector<HTMLDivElement>('#app')!;
let page = 'chat';
let activeChatId: string | null = null;
let selectedProjectId: string | null = null;
let agentMode = false;
let busy = false;
let activityText = '';
let chatFilter = '';
let workerStatus: WorkerStatus | null = null;
let workerError = '';
let providers: WorkerProvider[] = [];
let ollamaModels: Awaited<ReturnType<typeof getOllamaModels>>['models'] = [];
let runningOllama: Awaited<ReturnType<typeof getOllamaModels>>['running'] = [];
let hubResults: Awaited<ReturnType<typeof searchHuggingFace>>['models'] = [];
let hubQuery = '';
let hubLoading = false;
let installProgress = '';
let installing = false;
let providerModels: Record<string, Array<{ id: string; label: string; contextLength: number | null; source: string }>> = {};
let hubView: 'huggingface' | 'ollama' = 'huggingface';
let toastTimer = 0;

function esc(value: unknown) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
function markdown(value: string) {
  return value.split(/```([\w-]*)\n?([\s\S]*?)```/g).map((part, index) => {
    if (index % 3 === 2) return `<pre><code>${esc(part)}</code></pre>`;
    if (index % 3 === 1) return '';
    return `<p>${esc(part).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>').replace(/\n/g, '<br>')}</p>`;
  }).join('');
}
function relativeDate(value: string) {
  const date = new Date(value); return new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: 'short' }).format(date);
}
function activeChat() { return getWorkspace().chats.find((item) => item.id === activeChatId) ?? null; }
function projectName(id: string | null) { return getWorkspace().projects.find((item) => item.id === id)?.name ?? 'Ohne Projekt'; }
function providerChoices(): WorkerProvider[] {
  const configured = providers.filter((item) => item.configured && item.enabled && item.freeOnly);
  if (workerPaired() && workerStatus?.ollama.available) configured.unshift({ id: 'ollama', label: 'Ollama · lokal', model: '', enabled: true, freeOnly: true, configured: true, mode: 'local' });
  return configured;
}
function chosenProvider() { return providerChoices().find((item) => item.id === getWorkspace().settings.providerId) ?? null; }

function render() {
  const workspace = getWorkspace();
  const auth = currentUser();
  const sync = getSyncStatus();
  const title = ({ chat: 'Gespräch', chats: 'Deine Gespräche', projects: 'Projekte', agents: 'Agenten', tasks: 'Aufgaben', files: 'Dateien', hub: 'Model Hub', providers: 'KI einrichten', resources: 'Ressourcen', automations: 'Automatisierungen', settings: 'Einstellungen' } as Record<string, string>)[page] ?? 'Freiraum';
  appRoot.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand"><div class="brand-mark">✳</div><span>freiraum</span><button class="icon-button close-sidebar" data-action="close-sidebar" aria-label="Navigation schließen">×</button></div>
        <button class="new-chat" data-action="new-chat"><span>＋</span> Neues Gespräch <kbd>⌘ K</kbd></button>
        <nav class="main-nav" aria-label="Hauptnavigation">
          ${navItem('chat', '◉', 'Chat')}${navItem('chats', '▤', 'Gespräche', workspace.chats.filter((chat) => !chat.archived).length)}
          ${navItem('projects', '◇', 'Projekte', workspace.projects.length)}${navItem('agents', '◍', 'Agenten', workspace.tasks.filter((task) => task.status === 'running').length)}${navItem('tasks', '☷', 'Aufgaben', workspace.tasks.filter((task) => ['pending', 'running', 'paused', 'waiting'].includes(task.status)).length)}
          ${navItem('files', '▧', 'Dateien')}${navItem('hub', '✳', 'Model Hub')}${navItem('providers', '◈', 'KI einrichten')}${navItem('resources', '◌', 'Ressourcen')}${navItem('automations', '↻', 'Automatisierungen')}
        </nav>
        ${page === 'chats' ? `<div class="side-section"><div class="side-section-title">GESPRÄCHE</div><input class="search-input" id="chat-search" placeholder="Suchen…" value="${esc(chatFilter)}" />${renderChatList()}</div>` : ''}
        <div class="sidebar-bottom">
          <div class="sync-card"><span class="sync-dot ${sync.state}"></span><div><strong>${auth ? esc(auth.displayName ?? 'Google-Konto') : 'Privater Workspace'}</strong><small>${esc(sync.message)}</small></div></div>
          <button class="nav-item ${page === 'settings' ? 'active' : ''}" data-page="settings"><span class="nav-icon">⚙</span><span>Einstellungen</span></button>
          <div class="sidebar-foot">Lokaler Workspace <span>v0.1</span></div>
        </div>
      </aside>
      <div class="mobile-scrim" data-action="close-sidebar"></div>
      <main class="main-area">
        <header class="topbar"><button class="icon-button mobile-menu" data-action="open-sidebar" aria-label="Navigation öffnen">☰</button><div class="crumb">Workspace <span>/</span> ${esc(title)}</div>
          <div class="topbar-right"><span class="status-pill ${sync.state}"><i></i>${auth ? 'Synchronisiert' : 'Nur auf diesem Gerät'}</span>${auth ? `<button class="avatar-button" data-action="account" title="${esc(auth.email ?? '')}">${auth.photoURL ? `<img src="${esc(auth.photoURL)}" alt="" />` : initials(auth.displayName)}</button>` : firebaseConfigured() ? `<button class="signin-button" data-action="login">Mit Google anmelden</button>` : ''}<button class="avatar-button local-avatar" data-page="settings" title="Einstellungen">◦</button></div>
        </header>
        <div class="page-content">${renderPage()}</div>
      </main>
    </div>
    <div class="toast" id="toast" role="status"></div>
    <input id="import-file" type="file" accept="application/json" hidden />`;
  wirePageInputs();
}

function navItem(key: string, icon: string, label: string, count?: number) {
  const selected = page === key || (key === 'chat' && page === 'chat');
  return `<button class="nav-item ${selected ? 'active' : ''}" data-page="${key}"><span class="nav-icon">${icon}</span><span>${label}</span>${count ? `<small>${count}</small>` : ''}</button>`;
}
function renderChatList() {
  const chats = getWorkspace().chats.filter((item) => !item.archived && item.title.toLowerCase().includes(chatFilter.toLowerCase())).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!chats.length) return `<div class="empty-side">${chatFilter ? 'Keine Treffer' : 'Noch keine Gespräche'}</div>`;
  return chats.map((chat) => `<button class="chat-row ${chat.id === activeChatId ? 'selected' : ''}" data-action="select-chat" data-id="${esc(chat.id)}"><span class="chat-row-icon">○</span><span class="chat-row-main"><strong>${esc(chat.title)}</strong><small>${esc(projectName(chat.projectId))}</small></span><span class="chat-row-date">${relativeDate(chat.updatedAt)}</span></button>`).join('');
}

function renderPage() {
  switch (page) {
    case 'chat': return renderChat();
    case 'chats': return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">DEIN ARBEITSVERLAUF</span><h1>Gespräche</h1><p>Deine Unterhaltungen bleiben in deinem Workspace gespeichert.</p></div><button class="primary-button" data-action="new-chat">＋ Neues Gespräch</button></div><div class="toolbar"><input id="chat-search-main" class="search-input" placeholder="Gespräche durchsuchen" value="${esc(chatFilter)}" /><span class="muted">${getWorkspace().chats.filter((item) => !item.archived).length} aktiv</span></div><div class="list-card">${renderChatRows()}</div></section>`;
    case 'projects': return renderProjects();
    case 'agents': return renderAgents();
    case 'tasks': return renderTasks();
    case 'files': return renderFiles();
    case 'hub': return renderHub();
    case 'providers': return renderProviders();
    case 'resources': return renderResources();
    case 'automations': return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">ZEITGESTEUERTE ABLÄUFE</span><h1>Automatisierungen</h1><p>Für wiederkehrende Abläufe ist ein dauerhaft erreichbarer Backend-Worker erforderlich.</p></div></div><div class="notice-card"><div class="notice-icon">↻</div><div><strong>In dieser Ausbaustufe nicht verfügbar</strong><p>GitHub Pages kann keine Automatisierung im Hintergrund ausführen. Spätere Zeitpläne setzen einen Worker voraus. Hier gibt es noch keine funktionslosen Schaltflächen oder vorgetäuschten Läufe.</p></div></div></section>`;
    case 'settings': return renderSettings();
    default: return renderChat();
  }
}

function renderChatRows() {
  const chats = getWorkspace().chats.filter((item) => !item.archived && item.title.toLowerCase().includes(chatFilter.toLowerCase())).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!chats.length) return `<div class="empty-state compact"><div class="empty-art">◯</div><h2>Noch kein Gespräch</h2><p>Starte mit einer Frage oder Aufgabe.</p><button class="primary-button" data-action="new-chat">Gespräch starten</button></div>`;
  return chats.map((chat) => `<div class="list-row"><button class="list-row-main" data-action="select-chat" data-id="${esc(chat.id)}"><span class="list-glyph">◉</span><span><strong>${esc(chat.title)}</strong><small>${esc(projectName(chat.projectId))} · ${chat.messages.length} Nachrichten · ${relativeDate(chat.updatedAt)}</small></span></button><div class="row-actions"><button class="icon-button" data-action="rename-chat" data-id="${esc(chat.id)}" title="Umbenennen">✎</button><button class="icon-button" data-action="archive-chat" data-id="${esc(chat.id)}" title="Archivieren">⌑</button></div></div>`).join('');
}

function renderChat() {
  const chat = activeChat();
  const workspace = getWorkspace();
  const projectOptions = `<option value="">Ohne Projekt</option>${workspace.projects.map((item) => `<option value="${esc(item.id)}" ${item.id === (chat?.projectId ?? selectedProjectId) ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}`;
  const choices = providerChoices();
  const selectedProviderId = workspace.settings.providerId || '';
  const selectedProvider = choices.find((item) => item.id === selectedProviderId);
  const providerOptions = choices.length ? choices.map((item) => `<option value="${esc(item.id)}" ${item.id === selectedProviderId ? 'selected' : ''}>${esc(item.label)}</option>`).join('') : `<option value="">PC-Ausführung verbinden…</option>`;
  const modelChooser = selectedProviderId === 'ollama' ? `<select id="chat-model" aria-label="Lokales Modell">${ollamaModels.map((item) => `<option value="${esc(item.name)}" ${workspace.settings.model === item.name ? 'selected' : ''}>${esc(item.name)}</option>`).join('') || '<option value="">Modell installieren</option>'}</select>` : `<span class="model-caption">${esc(workspace.settings.model || selectedProvider?.model || 'Modell auswählen')}</span>`;
  const messages = chat?.messages ?? [];
  const linkedTask = workspace.tasks.filter((task) => task.chatId === chat?.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const empty = !messages.length;
  return `<section class="chat-page ${empty ? 'is-empty' : ''}">
    <div class="chat-toolbar"><div class="chat-context"><span class="context-spark">✳</span><select id="chat-project" aria-label="Projektkontext">${projectOptions}</select></div><div class="chat-tools"><select id="chat-provider" aria-label="KI-Provider">${providerOptions}</select>${modelChooser}<button class="mode-toggle ${agentMode ? 'enabled' : ''}" data-action="toggle-agent"><span class="toggle-indicator"></span> Agent</button>${chat ? `<button class="icon-button" title="Weitere Optionen" data-action="chat-menu">···</button>` : ''}</div></div>
    ${empty ? `<div class="welcome"><div class="welcome-orb">✳</div><span class="eyebrow">DEIN PRIVATER ARBEITSPLATZ</span><h1>Was möchtest du <em>angehen?</em></h1><p>Frag etwas, entwickle ein Projekt oder lass einen begrenzten Agentenlauf starten.</p>${(!workerPaired() || !providerChoices().length) ? `<article class="notice-card setup-callout"><div class="notice-icon">⌘</div><div><strong>Einrichtung noch nicht abgeschlossen</strong><p>Verbinde den lokalen Worker und trage deinen Provider-Schlüssel selbst ein. Er gehört nicht in den Chat.</p><button class="secondary-button" data-page="providers">Einrichtung öffnen</button></div></article>` : ''}<div class="suggestion-grid"><button data-prompt="Hilf mir, eine Idee in konkrete nächste Schritte zu übersetzen."><span>⌁</span><strong>Eine Idee sortieren</strong><small>Erstelle einen klaren, machbaren Plan.</small></button><button data-prompt="Lege ein Projekt für mein nächstes Vorhaben an. Frage nach dem Namen, falls du ihn nicht kennst."><span>◇</span><strong>Ein Projekt beginnen</strong><small>Struktur und Ziele festhalten.</small></button><button data-action="go-tasks"><span>☷</span><strong>Aufgaben ansehen</strong><small>Fortschritt und Checkpoints prüfen.</small></button></div></div>` : `<div class="chat-workspace"><div class="message-scroll" id="message-scroll">${messages.map(renderMessage).join('')}${busy ? `<div class="message assistant"><div class="message-avatar">✳</div><div class="message-body"><div class="message-author">Freiraum <span>arbeitet</span></div><div class="typing-indicator"><i></i><i></i><i></i></div>${activityText ? `<div class="activity-line">${esc(activityText)}</div>` : ''}</div></div>` : ''}</div>${linkedTask ? renderAgentPanel(linkedTask) : ''}</div>`}
    <div class="composer-wrap"><form class="composer" id="chat-form"><textarea id="composer-input" rows="1" placeholder="Schreib eine Nachricht…" aria-label="Nachricht" ${busy ? 'disabled' : ''}></textarea><div class="composer-bottom"><div class="composer-meta"><span class="composer-privacy">⌑ Deine Daten bleiben bei dir</span><span class="composer-mode ${agentMode ? 'agent-on' : ''}">${agentMode ? 'Agentenlauf' : 'Gespräch'}</span></div><button class="send-button" type="submit" ${busy ? 'disabled' : ''} aria-label="Senden">${busy ? '…' : '↑'}</button></div></form><p class="disclaimer">KI kann Fehler machen. Schreibaktionen des Agenten brauchen deine Freigabe.</p></div>
  </section>`;
}

function renderMessage(message: Message) {
  return `<article class="message ${message.role}"><div class="message-avatar">${message.role === 'assistant' ? '✳' : 'Du'}</div><div class="message-body"><div class="message-author">${message.role === 'assistant' ? 'Freiraum' : 'Du'}<time>${new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(message.createdAt))}</time></div><div class="message-content">${markdown(message.text)}</div>${message.role === 'assistant' ? `<button class="copy-message" data-action="copy-message" data-id="${esc(message.id)}">Kopieren</button>` : ''}</div></article>`;
}

function renderProjects() {
  const projects = getWorkspace().projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">DEIN KONTEXT</span><h1>Projekte</h1><p>Projekte halten Gespräche, Aufgaben und Notizen zusammen.</p></div><button class="primary-button" data-action="create-project">＋ Projekt anlegen</button></div>
    ${projects.length ? `<div class="project-grid">${projects.map((project) => `<article class="project-card"><div class="project-card-top"><div class="project-symbol">◇</div><button class="icon-button" data-action="edit-project" data-id="${esc(project.id)}">···</button></div><h2>${esc(project.name)}</h2><p>${esc(project.description || 'Noch keine Beschreibung')}</p><div class="project-card-foot"><span>${getWorkspace().tasks.filter((task) => task.projectId === project.id).length} Aufgaben</span><span>${project.documents.length} Dateien</span><button data-action="project-chat" data-id="${esc(project.id)}">Öffnen ↗</button></div></article>`).join('')}</div>` : `<div class="empty-state"><div class="empty-art">◇</div><h2>Dein nächstes Vorhaben beginnt hier</h2><p>Ein Projekt bündelt Ziele, Aufgaben und projektbezogene Notizen.</p><button class="primary-button" data-action="create-project">Erstes Projekt anlegen</button></div>`}
  </section>`;
}

function renderTasks() {
  const tasks = getWorkspace().tasks.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">CHECKPOINTS & FORTSCHRITT</span><h1>Aufgaben</h1><p>Ein unterbrochener Lauf bleibt gespeichert und kann manuell fortgesetzt werden.</p></div><button class="primary-button" data-action="create-task">＋ Aufgabe anlegen</button></div>
  <div class="task-filter"><span>Alle Aufgaben</span><span class="muted">${tasks.length} gesamt</span></div>
  ${tasks.length ? `<div class="task-list">${tasks.map(renderTask).join('')}</div>` : `<div class="empty-state"><div class="empty-art">☷</div><h2>Hier ist noch Platz</h2><p>Lege eine Aufgabe an und lass den Agenten sie in deinem Workspace bearbeiten.</p><button class="primary-button" data-action="create-task">Aufgabe anlegen</button></div>`}</section>`;
}

function renderAgents() {
  const tasks = getWorkspace().tasks.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const active = tasks.filter((task) => ['running', 'waiting'].includes(task.status));
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">LIVE WORKSPACE</span><h1>Agenten</h1><p>Aktivitätsmeldungen stammen aus tatsächlichen Modell- und Werkzeugereignissen.</p></div><button class="primary-button" data-page="tasks">Aufgaben öffnen</button></div>${active.length ? active.map((task) => renderAgentPanel(task, true)).join('') : `<div class="empty-state"><div class="empty-art">◍</div><h2>Kein Agent läuft gerade</h2><p>Starte einen Agentenlauf im Chat. Die aktuelle Version arbeitet im geöffneten Browser und speichert Checkpoints lokal.</p><button class="primary-button" data-page="chat">Zum Chat</button></div>`}${tasks.filter((task) => !['running', 'waiting'].includes(task.status)).length ? `<div class="task-filter"><span>Zuletzt bearbeitet</span><span class="muted">${tasks.length - active.length} Aufgaben</span></div><div class="task-list">${tasks.filter((task) => !['running', 'waiting'].includes(task.status)).slice(0, 10).map(renderTask).join('')}</div>` : ''}</section>`;
}

function renderAgentPanel(task: Task, full = false) {
  const statusLabel = ({ running: 'Arbeitet', waiting: 'Wartet auf Freigabe', paused: 'Pausiert', completed: 'Abgeschlossen', failed: 'Fehler', cancelled: 'Abgebrochen', pending: 'Bereit' } as Record<TaskStatus, string>)[task.status];
  const toolCount = task.journal.filter((entry) => entry.kind === 'tool').length;
  const entries = task.journal.slice(-12).reverse();
  return `<section class="agent-panel ${full ? 'standalone-agent' : ''}"><div class="agent-panel-head"><div class="agent-live-dot ${task.status}"></div><div class="agent-panel-title"><strong>${esc(task.title)}</strong><small>${esc(statusLabel)} · Checkpoints ${task.checkpoints} · Werkzeugereignisse ${toolCount}</small></div><div class="agent-panel-actions">${task.status === 'running' ? `<button class="small-button" data-action="pause-task" data-id="${esc(task.id)}">Pausieren</button>` : ['paused', 'pending', 'failed'].includes(task.status) ? `<button class="small-button primary-small" data-action="run-task" data-id="${esc(task.id)}">${task.history.length ? 'Fortsetzen' : 'Starten'}</button>` : ''}${['running', 'waiting'].includes(task.status) ? `<button class="small-button" data-action="stop-task" data-id="${esc(task.id)}">Abbrechen</button>` : ''}<button class="icon-button" data-action="task-details" data-id="${esc(task.id)}" title="Aufgabe öffnen">↗</button></div></div><div class="agent-panel-body"><div class="agent-current">${task.journal.at(-1) ? esc(task.journal.at(-1)!.text) : 'Noch kein Aktivitätsereignis.'}</div><ol class="activity-stream">${entries.map((entry) => `<li class="activity-event ${entry.kind}"><span class="activity-marker"></span><div><p>${esc(entry.text)}</p><time>${new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(entry.at))}</time></div></li>`).join('') || `<li class="activity-empty">Der Agent hat noch keine Werkzeug- oder Checkpoint-Ereignisse protokolliert.</li>`}</ol>${task.pendingTools?.length ? `<div class="approval-needed">Wartet auf Freigabe: ${task.pendingTools.map((item) => esc(toolTitle(item.name))).join(', ')}. Fortsetzen öffnet die Freigabe erneut.</div>` : ''}</div></section>`;
}

function renderTask(task: Task) {
  const labels: Record<TaskStatus, string> = { pending: 'Wartet', running: 'Läuft', waiting: 'Wartet auf dich', paused: 'Pausiert', failed: 'Fehlgeschlagen', completed: 'Abgeschlossen', cancelled: 'Abgebrochen' };
  const latest = task.journal.at(-1);
  const controls = task.status === 'running' ? `<button class="small-button" data-action="pause-task" data-id="${esc(task.id)}">Pausieren</button>` : ['pending', 'paused', 'failed', 'waiting'].includes(task.status) ? `<button class="small-button primary-small" data-action="run-task" data-id="${esc(task.id)}">${task.history.length ? 'Fortsetzen' : 'Starten'}</button>` : '';
  return `<article class="task-card"><div class="task-status ${task.status}"><span></span>${labels[task.status]}</div><div class="task-main"><h3>${esc(task.title)}</h3><p>${esc(task.prompt)}</p><div class="task-meta"><span>${esc(projectName(task.projectId))}</span><span>${esc(task.providerId)} · ${esc(task.model)}</span><span>Checkpoint ${task.checkpoints}</span><span>${relativeDate(task.updatedAt)}</span></div>${latest ? `<div class="task-last-event">${esc(latest.text)}</div>` : ''}${task.error ? `<div class="task-error">${esc(task.error)}</div>` : ''}${task.result ? `<details class="task-result"><summary>Ergebnis anzeigen</summary><div>${markdown(task.result)}</div></details>` : ''}<details class="task-journal"><summary>Aktivitätsjournal (${task.journal.length})</summary><ol>${task.journal.slice().reverse().map((entry) => `<li><span>${new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(entry.at))}</span>${esc(entry.text)}</li>`).join('')}</ol></details></div><div class="task-actions">${controls}${['running', 'waiting'].includes(task.status) ? `<button class="small-button" data-action="stop-task" data-id="${esc(task.id)}">Stoppen</button>` : ''}</div></article>`;
}

function renderFiles() {
  const entries = getWorkspace().projects.flatMap((project) => project.documents.map((file) => ({ ...file, projectName: project.name, projectId: project.id })));
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">PROJEKTDATEIEN</span><h1>Dateien</h1><p>Dateien sind aktuell einfache Textnotizen innerhalb eines Projekts.</p></div><button class="primary-button" data-page="projects">Zu Projekten</button></div>${entries.length ? `<div class="list-card">${entries.map((file) => `<button class="file-row" data-action="open-file" data-project="${esc(file.projectId)}" data-id="${esc(file.id)}"><span class="file-icon">▤</span><span><strong>${esc(file.name)}</strong><small>${esc(file.projectName)} · ${relativeDate(file.updatedAt)}</small></span><span class="row-arrow">↗</span></button>`).join('')}</div>` : `<div class="empty-state"><div class="empty-art">▧</div><h2>Noch keine Dateien</h2><p>Projektdateien kann der Agent nach deiner Freigabe als Textnotiz erstellen. Der Zugriff bleibt auf Workspace-Daten begrenzt.</p><button class="primary-button" data-page="projects">Projekte ansehen</button></div>`}</section>`;
}

function renderHub() {
  const localAvailable = workerStatus?.ollama.available && workerPaired();
  const hardware = workerStatus?.hardware;
  const localMarkup = `<div class="hub-install"><div><strong>Ollama Library Installation</strong><p>Gib eine Modell-ID aus der offiziellen Ollama Library ein. Ollama lädt Gewichte, prüft den Digest und registriert das Modell lokal. Vor dem Start kann die tatsächliche Downloadgröße unbekannt sein.</p></div><div class="install-row"><input id="ollama-model-id" placeholder="z. B. qwen3:8b" autocomplete="off"/><button class="primary-button" data-action="install-ollama" ${installing ? 'disabled' : ''}>${installing ? 'Wird installiert…' : 'Lokal installieren'}</button></div>${installProgress ? `<div class="install-progress"><span class="install-spinner"></span>${esc(installProgress)}</div>` : ''}</div><div class="hub-results-head"><strong>Auf diesem PC installiert</strong><span>${localAvailable ? `${ollamaModels.length} Modelle` : 'Ollama nicht verbunden'}</span></div>${localAvailable && ollamaModels.length ? `<div class="model-result-list">${ollamaModels.map((item) => renderLocalModel(item)).join('')}</div>` : `<div class="notice-card"><div class="notice-icon">◉</div><div><strong>${localAvailable ? 'Noch keine lokalen Modelle' : 'PC-Ausführung und Ollama verbinden'}</strong><p>${localAvailable ? 'Installiere ein Modell über die Ollama Library.' : 'Auf diesem PC Ollama und den PC-Dienst starten, danach den Verbindungscode in KI einrichten eingeben.'}</p></div></div>`}`;
  const huggingFaceMarkup = `<div class="hub-search"><form id="hub-search-form"><span>⌕</span><input id="hub-search" placeholder="Modellname oder Familie suchen, z. B. Qwen, GLM, Llama…" value="${esc(hubQuery)}"/><button type="submit" class="secondary-button" ${hubLoading ? 'disabled' : ''}>${hubLoading ? 'Suche…' : 'Suchen'}</button></form><div class="field-help">Katalogdaten kommen live von der Hugging Face Hub API. Größe, Lizenz und Fähigkeiten können fehlen oder vom Repository abhängen; fehlende Angaben werden als unbekannt angezeigt.</div></div>${hubResults.length ? `<div class="hub-results-head"><strong>Suchergebnisse</strong><span>${hubResults.length} Treffer · Hugging Face Hub API</span></div><div class="model-result-list">${hubResults.map((item) => `<article class="model-result"><div class="model-result-icon">◇</div><div class="model-result-main"><strong>${esc(item.id)}</strong><small>${esc(item.pipeline ?? 'Aufgabe nicht angegeben')} · ${esc(item.license ?? 'Lizenz unbekannt')} · Downloads ${item.downloads == null ? 'unbekannt' : item.downloads.toLocaleString('de-DE')}</small><div class="tag-list">${item.tags.slice(0, 4).map((tag) => `<span>${esc(tag)}</span>`).join('')}</div></div><a href="https://huggingface.co/${encodeURIComponent(item.id).replaceAll('%2F', '/')}" target="_blank" rel="noreferrer" class="small-button">Details ↗</a></article>`).join('')}</div>` : hubQuery.length > 1 && !hubLoading ? `<div class="empty-side">Keine Ergebnisse für „${esc(hubQuery)}“.</div>` : `<div class="hub-empty">Suche nach Modellfamilien oder einer konkreten Modell-ID.</div>`}<div class="hub-note">Hugging Face-Suchergebnisse sind Discovery-Daten. Sie werden nicht automatisch installiert: eine Repo-ID allein beweist weder Ollama-Kompatibilität noch Dateigröße, Lizenzfreigabe oder passende Quantisierung. Installationen erfolgen separat über eine exakte Modell-ID der Ollama Library.</div>`;
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">MODEL DISCOVERY & LOCAL RUNTIME</span><h1>Model Hub</h1><p>Suche im Hugging Face Hub oder verwalte Modelle, die Ollama auf diesem PC installiert hat.</p></div><span class="cost-policy">LOCAL FIRST</span></div>
    <div class="hub-tabs"><button class="hub-tab ${hubView === 'huggingface' ? 'active' : ''}" data-action="hub-tab" data-tab="huggingface">Hugging Face Suche</button><button class="hub-tab ${hubView === 'ollama' ? 'active' : ''}" data-action="hub-tab" data-tab="ollama">Lokale Modelle ${localAvailable ? `· ${ollamaModels.length}` : ''}</button></div>
    <div class="hub-hardware">${hardware ? `<span class="hardware-pill">${esc(hardware.platform)} · ${esc(hardware.architecture)}</span><span class="hardware-pill">${hardware.cores} CPU-Kerne</span><span class="hardware-pill">RAM ${formatBytes(hardware.ramTotalBytes)} (${formatBytes(hardware.ramFreeBytes)} frei)</span><span class="hardware-pill">GPU / VRAM: unbekannt</span>` : `<span class="muted">Hardwaremessung erfordert einen gekoppelten Local Worker.</span>`}</div>
    ${hubView === 'huggingface' ? huggingFaceMarkup : localMarkup}
  </section>`;
}

function renderLocalModel(item: (typeof ollamaModels)[number]) {
  const running = runningOllama.some((model) => model.name === item.name);
  return `<article class="model-result"><div class="model-result-icon local-model">◉</div><div class="model-result-main"><strong>${esc(item.name)}</strong><small>${esc(item.details?.family ?? 'Family unbekannt')} · ${esc(item.details?.parameter_size ?? 'Parameter unbekannt')} · ${esc(item.details?.quantization_level ?? 'Quantisierung unbekannt')} · ${formatBytes(item.size)}</small><div class="tag-list"><span>${running ? 'Läuft' : 'Installiert'}</span><span>${esc(item.details?.format ?? 'Format unbekannt')}</span><span>Digest ${esc(item.digest.slice(0, 12))}…</span></div></div><div class="model-actions"><button class="small-button" data-action="test-ollama" data-model="${esc(item.name)}">${running ? 'Testen' : 'Laden & testen'}</button>${running ? `<button class="small-button" data-action="unload-ollama" data-model="${esc(item.name)}">Stoppen</button>` : ''}<button class="small-button danger-small" data-action="delete-ollama" data-model="${esc(item.name)}">Löschen</button></div></article>`;
}

function renderProviders() {
  const configured = providers.filter((item) => item.configured);
  const registry = providers;
  const selected = registry[0]?.id ?? 'gemini';
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">EINRICHTUNG & SICHERE ZUGÄNGE</span><h1>KI einrichten</h1><p>GitHub zeigt die Oberfläche, aber führt keine KI aus. In der heutigen Version laufen Provider-Keys und lokale Modelle auf deinem PC.</p></div><span class="cost-policy">FREE_ONLY</span></div>
    <article class="settings-card setup-guide"><div class="settings-title"><div class="settings-icon">①</div><div><h2>Cloud-Ausführung noch nicht eingerichtet</h2><p>GitHub Pages liefert nur die Website. Der separate PC-Dienst führt heute Modellaufrufe aus und verschlüsselt dort deine Provider-Keys. Eine reine Cloud-Ausführung mit Schlüsselspeicher ist noch nicht eingerichtet. <a href="https://github.com/rxplxcxd/agentix/blob/main/REQUIREMENTS.md" target="_blank" rel="noreferrer">Voraussetzungen und Cloud-Optionen ansehen</a>.</p></div></div><details class="setup-details"><summary>Aktuelle PC-Ausführung einrichten (optional)</summary><ol class="setup-steps"><li><strong>PC-Dienst starten:</strong> Doppelklicke auf <code>start-worker.bat</code>. Beim ersten Start legst du im Terminal ein lokales Speicherpasswort mit mindestens 12 Zeichen fest.</li><li><strong>Diese Website erlauben:</strong> Beim Worker-Start gibst du die Origin ein, von der du die App öffnest. Aktuelle Origin: <code>${esc(location.origin)}</code>. Für eine GitHub-Pages-URL ist das nur <code>https://BENUTZER.github.io</code> (ohne Repository-Pfad).</li><li><strong>PC verbinden:</strong> Kopiere den Pairing-Code aus dem Worker-Fenster in das Feld unten. Danach kannst du hier Provider-Schlüssel auf diesem PC speichern oder Ollama verbinden.</li></ol></details></article>
    <article class="settings-card"><div class="settings-title"><div class="settings-icon">⌘</div><div><h2>Ausführung auf diesem PC</h2><p>${workerStatus ? `Erreichbar · ${esc(workerStatus.name)} ${esc(workerStatus.version)}` : 'Nicht erreichbar'}</p></div><span class="provider-status ${workerStatus ? 'connected' : ''}"><i></i>${workerStatus ? 'Online' : 'Offline'}</span></div>${workerError ? `<p class="task-error">${esc(workerError)}</p>` : ''}<div class="key-entry"><input type="password" id="worker-pair-token" autocomplete="off" placeholder="Verbindungscode aus dem PC-Dienst"/><button class="secondary-button" data-action="pair-worker">${workerPaired() ? 'Neu koppeln' : 'PC verbinden'}</button>${workerPaired() ? `<button class="quiet-button" data-action="unpair-worker">Trennen</button>` : ''}</div><div class="field-help">Der Worker lauscht nur auf 127.0.0.1. Pairing-Code bleibt im Sitzungsspeicher des Browsers. Provider-Schlüssel werden im Worker mit AES-256-GCM verschlüsselt und sind nicht Teil des öffentlichen Frontends.</div></article>
    ${workerPaired() ? `<article class="settings-card"><div class="settings-title"><div class="settings-icon">＋</div><div><h2>Provider hinzufügen oder aktualisieren</h2><p>Cloud-Provider standardmäßig blockiert; für Nutzung in FREE_ONLY musst du das konkrete Gratis-Kontingent prüfen und ausdrücklich bestätigen.</p></div></div><div class="provider-form"><label class="field-label" for="provider-id">Anbieter</label><select id="provider-id" class="select-field">${registry.map((item) => `<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('')}</select><label class="field-label" for="provider-model">Modell-ID</label><div class="model-entry"><input id="provider-model" placeholder="Exakte Modell-ID vom Anbieter"/><button class="secondary-button" data-action="sync-provider-models">Modelle synchronisieren</button></div><div class="field-help" id="provider-model-list">${providerModels[selected]?.length ? providerModels[selected].map((item) => `<button class="model-choice" data-action="choose-provider-model" data-model="${esc(item.id)}">${esc(item.id)}</button>`).join('') : 'Die Verfügbarkeit wird erst durch den echten Provider-Endpunkt bestätigt.'}</div><label class="field-label" for="provider-key">API-Key</label><input class="provider-key" type="password" id="provider-key" autocomplete="off" placeholder="Wird zur verschlüsselten Speicherung an diesen PC gesendet"/><label class="checkbox-row"><input id="provider-free-only" type="checkbox"/><span>Ich habe geprüft, dass genau dieser Provider und Modellzugang kostenlos bleibt. Bei Kostenunsicherheit bleibt er blockiert.</span></label><div class="provider-actions"><button class="primary-button" data-action="save-provider">Auf diesem PC verschlüsselt speichern</button><span class="field-help">Key erscheint nicht in der Oberfläche nach dem Speichern.</span></div></div></article>` : ''}
    <div class="hub-results-head"><strong>Verfügbare Anbieter</strong><span>${configured.length} eingerichtet · Schlüssel werden nie angezeigt</span></div><div class="provider-registry">${workerStatus?.ollama.available ? `<article class="provider-row"><div class="provider-icon">◉</div><div class="provider-row-main"><strong>Ollama lokal</strong><small>Modellzugriff ohne Cloud-Key · ${ollamaModels.length} installierte Modelle</small></div><span class="provider-status connected"><i></i>Erreichbar</span><button class="small-button" data-page="hub">Modelle</button></article>` : ''}${registry.map((item) => `<article class="provider-row"><div class="provider-icon">◇</div><div class="provider-row-main"><strong>${esc(item.label)}</strong><small>${item.configured ? `Modell ${esc(item.model)} · ${item.freeOnly ? 'Gratiszugang bestätigt' : 'Gesperrt (Kostenklasse unbekannt)'}` : 'Nicht eingerichtet'}</small></div><span class="provider-status ${item.configured && item.enabled ? 'connected' : ''}"><i></i>${item.configured ? item.enabled ? 'Aktiv' : 'Deaktiviert' : 'Nicht eingerichtet'}</span>${item.configured ? `${item.freeOnly && item.enabled ? `<button class="small-button" data-action="test-provider" data-id="${esc(item.id)}">Verbindung testen</button>` : ''}<button class="small-button" data-action="toggle-provider" data-id="${esc(item.id)}" data-enabled="${item.enabled ? 'false' : 'true'}">${item.enabled ? 'Deaktivieren' : 'Aktivieren'}</button><button class="small-button danger-small" data-action="remove-provider" data-id="${esc(item.id)}">Entfernen</button>` : ''}</article>`).join('')}${!registry.length && !workerStatus?.ollama.available ? `<div class="notice-card"><div class="notice-icon">⌘</div><div><strong>${workerPaired() ? 'Keine Providerdaten' : 'PC noch nicht verbunden'}</strong><p>${workerPaired() ? esc(workerError || 'Prüfe, ob der PC-Dienst entsperrt ist.') : 'Starte den PC-Dienst und verbinde ihn über den Code oben.'}</p></div></div>` : ''}</div>
    <div class="provider-note">Ein Provider-Modellkatalog bestätigt nur, dass der Anbieter es meldet. Verfügbarkeit, Rate-Limits, Kontingente, Lizenz und Kosten bleiben beim jeweiligen Anbieter zu prüfen. OpenRouter wird in FREE_ONLY zusätzlich auf Modell-IDs mit <code>:free</code> begrenzt.</div>
  </section>`;
}

function renderResources() {
  const workspace = getWorkspace();
  const active = workspace.tasks.filter((task) => task.status === 'running').length;
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">KOSTEN & KONTINGENTE</span><h1>Ressourcen</h1><p>Nur gemessene oder ausdrücklich unbekannte Werte anzeigen.</p></div><span class="cost-policy">FREE_ONLY</span></div><div class="metric-grid"><article class="metric-card"><small>Aktive Agenten</small><strong>${active}</strong><span>Im aktuellen Browser</span></article><article class="metric-card"><small>Aufgaben gesamt</small><strong>${workspace.tasks.length}</strong><span>Persistiert im Workspace</span></article><article class="metric-card"><small>Projekte</small><strong>${workspace.projects.length}</strong><span>Persönlicher Bereich</span></article><article class="metric-card"><small>API-Kosten</small><strong>Unbekannt</strong><span>Keine Billing-Schnittstelle</span></article></div>${workerStatus ? `<article class="resource-provider"><div class="resource-name"><span class="provider-icon">⌘</span><div><strong>Lokaler PC</strong><small>Werte direkt vom PC-Dienst / Node.js OS API</small></div></div><div class="provider-details"><div><small>CPU</small><strong>${esc(workerStatus.hardware.cpu)} · ${workerStatus.hardware.cores} Kerne</strong></div><div><small>RAM</small><strong>${formatBytes(workerStatus.hardware.ramFreeBytes)} frei von ${formatBytes(workerStatus.hardware.ramTotalBytes)}</strong></div><div><small>GPU</small><strong>${esc(workerStatus.hardware.gpu)}</strong></div><div><small>VRAM</small><strong>${workerStatus.hardware.vramBytes == null ? 'Unbekannt' : formatBytes(workerStatus.hardware.vramBytes)}</strong></div></div><p>CPU- und RAM-Werte werden beim Öffnen dieser Ansicht vom Worker gemessen; GPU-/VRAM-Telemetrie ist noch nicht implementiert.</p></article>` : `<article class="notice-card"><div class="notice-icon">⌘</div><div><strong>PC-Dienst nicht verbunden</strong><p>CPU, RAM und lokaler Modellstatus sind ohne PC-Dienst unbekannt.</p></div></article>`}<article class="resource-provider"><div><div class="resource-name"><span class="provider-icon">◈</span><div><strong>Cloud Provider</strong><small>Kontingentdaten werden nicht automatisch abgerufen</small></div></div><span class="unknown-badge">Unbekannt</span></div><p>Prüfe Modellkosten und tatsächliche Gratis-Kontingente direkt beim Anbieter. Die App blockiert Cloud Provider, bis du den kostenlosen Zugang pro Provider ausdrücklich bestätigst.</p></article><div class="resource-footnote">Lokaler Browser-Speicherstatus: IndexedDB. Browser stellen keine konsistente genaue Quotenmessung bereit.</div></section>`;
}

function renderSettings() {
  const auth = currentUser();
  const sync = getSyncStatus();
  const theme = getTheme();
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">DEIN WORKSPACE</span><h1>Einstellungen</h1><p>Verbindungen, Modellzugang und Daten verwalten.</p></div></div>
    <article class="settings-card"><div class="settings-title"><div class="settings-icon">◈</div><div><h2>Modelle & Zugangsdaten</h2><p>Provider verwalten, Modellkataloge synchronisieren und Schlüssel sicher im PC-Dienst ablegen.</p></div></div><button class="secondary-button" data-page="providers">KI einrichten</button><button class="secondary-button" data-page="hub">Model Hub öffnen</button><div class="field-help">API-Keys werden nicht in die öffentliche Website geschrieben. Im aktuellen Stand werden sie nur verschlüsselt auf einem verbundenen PC gespeichert; für Anfragen muss dessen PC-Dienst laufen.</div></article>
    <article class="settings-card"><div class="settings-title"><div class="settings-icon google-icon">G</div><div><h2>Google Anmeldung & Cloud-Sync</h2><p>${firebaseConfigured() ? 'Firebase ist für diese App konfiguriert.' : 'Optional. Ohne Firebase bleiben Daten nur auf diesem Gerät.'}</p></div><span class="provider-status ${auth ? 'connected' : ''}"><i></i>${auth ? 'Angemeldet' : firebaseConfigured() ? 'Nicht angemeldet' : 'Nicht eingerichtet'}</span></div>${auth ? `<div class="signed-in"><span>${esc(auth.displayName ?? auth.email ?? 'Google-Nutzer')}</span><button class="secondary-button" data-action="logout">Abmelden</button></div>` : firebaseConfigured() ? `<p class="field-help">${esc(sync.message)}. Melde dich an, um persönliche Daten unter deiner Firebase-UID in Firestore zu synchronisieren.</p><button class="secondary-button" data-action="login">Mit Google anmelden</button>` : `<div class="field-help">Lege ein Firebase-Projekt im kostenlosen Spark-Tarif an und konfiguriere die Web-App-Werte im Deployment. Die Schritt-für-Schritt-Anleitung steht in <strong>SETUP.md</strong> und <strong>DEPLOYMENT.md</strong>.</div>`}</article>
    <article class="settings-card"><div class="settings-title"><div class="settings-icon">⇄</div><div><h2>Workspace-Daten</h2><p>Chats, Projekte und Aufgaben exportieren oder wiederherstellen.</p></div></div><div class="data-actions"><button class="secondary-button" data-action="export">Workspace exportieren (.json)</button><button class="secondary-button" data-action="import">Workspace importieren</button><span class="field-help">Der Export enthält keine API-Keys. Bewahre Backups an einem sicheren Ort auf.</span></div></article>
    <article class="settings-card"><div class="settings-title"><div class="settings-icon">◐</div><div><h2>Erscheinungsbild</h2><p>Light, Dark oder System Theme</p></div></div><select id="theme-select" class="select-field"><option value="system" ${theme === 'system' ? 'selected' : ''}>System</option><option value="light" ${theme === 'light' ? 'selected' : ''}>Hell</option><option value="dark" ${theme === 'dark' ? 'selected' : ''}>Dunkel</option></select></article>
    <div class="settings-note"><strong>Kostenkontrolle: FREE_ONLY</strong><span>Cloud Provider werden blockiert, bis du ihr kostenloses Kontingent ausdrücklich bestätigt hast. Lokale Ollama-Modelle haben keine API-Gebühr.</span></div>
  </section>`;
}

function wirePageInputs() {
  const input = document.querySelector<HTMLTextAreaElement>('#composer-input');
  if (input) { input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 180)}px`; }); input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); document.querySelector<HTMLFormElement>('#chat-form')?.requestSubmit(); } }); }
  const search = document.querySelector<HTMLInputElement>('#chat-search');
  if (search) search.addEventListener('input', () => { chatFilter = search.value; const section = document.querySelector('.side-section'); if (section) { section.innerHTML = `<div class="side-section-title">GESPRÄCHE</div><input class="search-input" id="chat-search" placeholder="Suchen…" value="${esc(chatFilter)}" />${renderChatList()}`; section.querySelector<HTMLInputElement>('#chat-search')?.addEventListener('input', (event) => { chatFilter = (event.target as HTMLInputElement).value; render(); document.querySelector<HTMLInputElement>('#chat-search')?.focus(); }); } });
  const searchMain = document.querySelector<HTMLInputElement>('#chat-search-main');
  if (searchMain) searchMain.addEventListener('input', () => { chatFilter = searchMain.value; const list = document.querySelector('.list-card'); if (list) list.innerHTML = renderChatRows(); });
  document.querySelector<HTMLSelectElement>('#chat-provider')?.addEventListener('change', async (event) => {
    const choice = (event.target as HTMLSelectElement).value;
    const selected = providerChoices().find((item) => item.id === choice);
    getWorkspace().settings.providerId = choice;
    if (choice === 'ollama') getWorkspace().settings.model = ollamaModels[0]?.name ?? '';
    else if (selected?.model) getWorkspace().settings.model = selected.model;
    await saveWorkspace(); render();
  });
  document.querySelector<HTMLSelectElement>('#chat-model')?.addEventListener('change', async (event) => { getWorkspace().settings.model = (event.target as HTMLSelectElement).value; await saveWorkspace(); render(); });
  document.querySelector<HTMLSelectElement>('#theme-select')?.addEventListener('change', (event) => setTheme((event.target as HTMLSelectElement).value as ThemeMode));
  const hubForm = document.querySelector<HTMLFormElement>('#hub-search-form');
  if (hubForm) hubForm.addEventListener('submit', (event) => { event.preventDefault(); const value = document.querySelector<HTMLInputElement>('#hub-search')?.value.trim() ?? ''; void performHubSearch(value); });
  const providerSelector = document.querySelector<HTMLSelectElement>('#provider-id');
  if (providerSelector) providerSelector.addEventListener('change', () => { const models = providerModels[providerSelector.value] ?? []; const host = document.querySelector<HTMLDivElement>('#provider-model-list'); if (host) host.innerHTML = models.length ? models.map((item) => `<button class="model-choice" data-action="choose-provider-model" data-model="${esc(item.id)}">${esc(item.id)}</button>`).join('') : 'Die Verfügbarkeit wird erst durch den echten Provider-Endpunkt bestätigt.'; });
  const importInput = document.querySelector<HTMLInputElement>('#import-file');
  if (importInput) importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0]; if (!file) return;
    try { await replaceWorkspace(JSON.parse(await file.text())); activeChatId = null; render(); toast('Workspace wiederhergestellt.'); }
    catch (error) { toast(error instanceof Error ? error.message : 'Import fehlgeschlagen.'); }
    importInput.value = '';
  });
  const form = document.querySelector<HTMLFormElement>('#chat-form');
  if (form) form.addEventListener('submit', (event) => { event.preventDefault(); const textarea = document.querySelector<HTMLTextAreaElement>('#composer-input'); const value = textarea?.value.trim(); if (value && !busy) void sendMessage(value); });
  document.querySelector<HTMLDivElement>('#message-scroll')?.scrollTo(0, 1e9);
}

function navTo(next: string) { page = next; render(); document.querySelector('#sidebar')?.classList.remove('open'); document.body.classList.remove('nav-open'); }
function toast(text: string) { const element = document.querySelector<HTMLDivElement>('#toast'); if (!element) return; element.textContent = text; element.classList.add('show'); window.clearTimeout(toastTimer); toastTimer = window.setTimeout(() => element.classList.remove('show'), 3400); }
function initials(value: string | null) { return value?.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase() ?? 'G'; }
function newChat(projectId: string | null = null) {
  const chat: Chat = { id: makeId('chat'), title: 'Neues Gespräch', projectId, messages: [], archived: false, createdAt: now(), updatedAt: now() };
  getWorkspace().chats.unshift(chat); activeChatId = chat.id; page = 'chat'; void saveWorkspace(); render(); document.querySelector<HTMLTextAreaElement>('#composer-input')?.focus();
}
function updateChat(chat: Chat, message: Message) { chat.messages.push(message); chat.updatedAt = now(); if (chat.title === 'Neues Gespräch' && message.role === 'user') chat.title = message.text.slice(0, 48).replace(/\s+/g, ' ') || 'Neues Gespräch'; }
function makeMessage(role: Message['role'], text: string): Message { return { id: makeId('msg'), role, text, createdAt: now() }; }
type ThemeMode = 'light' | 'dark' | 'system';
function getTheme(): ThemeMode { const value = localStorage.getItem('freiraum-theme'); return value === 'light' || value === 'dark' ? value : 'system'; }
function setTheme(theme: ThemeMode) { localStorage.setItem('freiraum-theme', theme); document.documentElement.dataset.theme = theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme; render(); }
function formatBytes(value: number | null | undefined) { if (value == null || !Number.isFinite(value)) return 'Unbekannt'; if (value < 1024) return `${value} B`; const units = ['KB', 'MB', 'GB', 'TB']; let size = value; let index = -1; do { size /= 1024; index += 1; } while (size >= 1024 && index < units.length - 1); return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[index]}`; }

function approvalPrompt(tool: string, details: string) {
  return new Promise<boolean>((resolve) => {
    const layer = document.createElement('div');
    layer.className = 'approval-overlay'; layer.setAttribute('role', 'dialog'); layer.setAttribute('aria-modal', 'true');
    layer.innerHTML = `<div class="approval-dialog"><div class="approval-symbol">✓</div><span class="eyebrow">BENUTZERFREIGABE</span><h2>Aktion bestätigen</h2><p>Der Agent möchte <strong>${esc(toolTitle(tool))}</strong>.</p><pre>${esc(details || 'Keine zusätzlichen Parameter.')}</pre><div class="approval-actions"><button class="secondary-button" data-decision="deny">Ablehnen</button><button class="primary-button" data-decision="allow">Freigeben</button></div></div>`;
    const finish = (decision: boolean) => { layer.remove(); resolve(decision); };
    layer.addEventListener('click', (event) => { if (event.target === layer) finish(false); const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-decision]'); if (button) finish(button.dataset.decision === 'allow'); });
    document.body.append(layer); layer.querySelector<HTMLButtonElement>('[data-decision="allow"]')?.focus();
  });
}

async function refreshWorkerData() {
  try {
    workerStatus = await getWorkerStatus(); workerError = '';
    if (workerPaired()) {
      const result = await getProviders(); providers = result.providers;
      if (workerStatus.ollama.available) {
        const local = await getOllamaModels(); ollamaModels = local.models; runningOllama = local.running;
      } else { ollamaModels = []; runningOllama = []; }
    } else { providers = []; ollamaModels = []; runningOllama = []; }
  } catch (error) {
    workerStatus = null;
    workerError = error instanceof Error ? error.message : 'PC-Dienst nicht erreichbar.';
    if (workerPaired()) providers = [];
  }
  render();
}

async function performHubSearch(query: string) {
  hubQuery = query; hubLoading = true; render();
  try { const result = await searchHuggingFace(query); hubResults = result.models; }
  catch (error) { hubResults = []; toast(error instanceof Error ? error.message : 'Modellsuche fehlgeschlagen.'); }
  finally { hubLoading = false; render(); }
}

async function storeProviderFromForm() {
  const id = document.querySelector<HTMLSelectElement>('#provider-id')?.value ?? '';
  const model = document.querySelector<HTMLInputElement>('#provider-model')?.value.trim() ?? '';
  const apiKey = document.querySelector<HTMLInputElement>('#provider-key')?.value ?? '';
  const freeOnly = document.querySelector<HTMLInputElement>('#provider-free-only')?.checked ?? false;
  if (!id || !model || !apiKey) { toast('Anbieter, Modell-ID und API-Key ausfüllen.'); return; }
  if (!freeOnly && !window.confirm('Ohne Bestätigung des Gratiszugangs bleibt der Provider in FREE_ONLY blockiert. Trotzdem lokal verschlüsselt speichern?')) return;
  try {
    await saveProvider({ id, model, apiKey, freeOnly });
    const input = document.querySelector<HTMLInputElement>('#provider-key'); if (input) input.value = '';
    providers = (await getProviders()).providers;
    toast('Provider auf diesem PC verschlüsselt gespeichert. Der API-Key wurde nicht zurückgegeben.'); render();
  } catch (error) { toast(error instanceof Error ? error.message : 'Provider konnte nicht gespeichert werden.'); }
}

async function synchronizeProviderModels() {
  const id = document.querySelector<HTMLSelectElement>('#provider-id')?.value ?? '';
  try { providerModels[id] = (await listProviderModels(id)).models; render(); toast(`${providerModels[id].length} Modell-IDs vom Provider erhalten.`); }
  catch (error) { toast(error instanceof Error ? error.message : 'Modellliste konnte nicht geladen werden.'); }
}

async function setProviderModel(model: string) {
  const id = document.querySelector<HTMLSelectElement>('#provider-id')?.value ?? '';
  if (!id || !model) return;
  try { await updateProvider(id, { model }); providers = (await getProviders()).providers; if (getWorkspace().settings.providerId === id) getWorkspace().settings.model = model; await saveWorkspace(); render(); toast('Modell gespeichert.'); }
  catch (error) { toast(error instanceof Error ? error.message : 'Modell konnte nicht gespeichert werden.'); }
}

async function installOllamaFromForm() {
  const input = document.querySelector<HTMLInputElement>('#ollama-model-id'); const model = input?.value.trim() ?? '';
  if (!model) { toast('Gib eine exakte Modell-ID aus der Ollama Library ein.'); return; }
  if (!workerPaired()) { toast('Verbinde zuerst den PC-Dienst unter KI einrichten.'); return; }
  if (!window.confirm(`Ollama soll „${model}“ aus der Ollama Library herunterladen. Die Modellgröße ist vor dem Pull nicht verlässlich bekannt. Prüfe freien Speicher und Hardware. Fortfahren?`)) return;
  installing = true; installProgress = 'Warte auf Ollama…'; render();
  try {
    await installOllamaModel(model, (status, completed, total) => { installProgress = total ? `${status} · ${formatBytes(completed)} / ${formatBytes(total)} (${Math.floor(completed! / total * 100)}%)` : status; render(); });
    installProgress = 'Ollama meldet den Pull als abgeschlossen.'; await refreshWorkerData(); toast('Modell wurde von Ollama registriert.');
  } catch (error) { installProgress = ''; toast(error instanceof Error ? error.message : 'Modellinstallation fehlgeschlagen.'); }
  finally { installing = false; render(); }
}

async function sendMessage(text: string) {
  let chat = activeChat();
  if (!chat) { const workspace = getWorkspace(); chat = { id: makeId('chat'), title: 'Neues Gespräch', projectId: selectedProjectId, messages: [], archived: false, createdAt: now(), updatedAt: now() }; workspace.chats.unshift(chat); activeChatId = chat.id; }
  const prompt = text;
  updateChat(chat, makeMessage('user', text));
  const textarea = document.querySelector<HTMLTextAreaElement>('#composer-input'); if (textarea) textarea.value = '';
  await saveWorkspace();
  if (!workerPaired()) { toast('Verbinde zuerst den PC-Dienst unter KI einrichten.'); page = 'providers'; render(); return; }
  const provider = chosenProvider();
  if (!provider) { toast('Wähle oder konfiguriere einen kostenlosen Provider.'); page = 'providers'; render(); return; }
  if (!getWorkspace().settings.model) { toast('Wähle zuerst ein Modell aus.'); page = provider.id === 'ollama' ? 'hub' : 'providers'; render(); return; }
  busy = true; activityText = 'Verbindung wird vorbereitet…'; render();
  if (agentMode) await sendAgent(chat, prompt);
  else await sendRegular(chat);
  busy = false; activityText = ''; render();
}

async function sendRegular(chat: Chat) {
  try {
    const history = chat.messages.slice(-20).map((message) => ({ role: message.role, content: message.text }));
    const result = await chatWithModel({ providerId: getWorkspace().settings.providerId, model: getWorkspace().settings.model, history });
    if (!result.text) throw new Error('Das Modell hat keine Textantwort geliefert.');
    updateChat(chat, makeMessage('assistant', result.text)); await saveWorkspace();
  } catch (error) { updateChat(chat, makeMessage('assistant', `Die Anfrage konnte nicht abgeschlossen werden.\n\n${error instanceof Error ? error.message : 'Unbekannter Fehler'}`)); await saveWorkspace(); }
}

async function sendAgent(chat: Chat, prompt: string) {
  const task: Task = { id: makeId('task'), title: prompt.slice(0, 100), prompt, projectId: chat.projectId, chatId: chat.id, providerId: getWorkspace().settings.providerId, model: getWorkspace().settings.model, status: 'pending', journal: [], checkpoints: 0, history: [], pendingTools: [], toolIndex: 0, createdAt: now(), updatedAt: now() };
  getWorkspace().tasks.unshift(task); await saveWorkspace();
  await executeTask(task, chat);
}

async function executeTask(task: Task, chat?: Chat) {
  task.providerId ||= getWorkspace().settings.providerId;
  task.model ||= getWorkspace().settings.model;
  const target = chat ?? getWorkspace().chats.find((item) => item.id === task.chatId);
  busy = true; activityText = 'Agentenlauf wird gestartet…'; render();
  await runAgentTask(task.id, task.providerId, task.model, {
    activity: (text) => { activityText = text; render(); },
    approve: async (call) => {
      const summary = Object.entries(call.args).map(([key, value]) => `${key}: ${typeof value === 'string' ? value.slice(0, 220) : JSON.stringify(value)}`).join('\n');
      return await approvalPrompt(call.name, summary);
    },
    final: (text) => { if (target) updateChat(target, makeMessage('assistant', text)); void saveWorkspace(); },
  });
  if (target && task.status !== 'completed') {
    const updated = getWorkspace().tasks.find((item) => item.id === task.id)!;
    if (updated.status === 'paused' && updated.error) updateChat(target, makeMessage('assistant', `Der Agent hat an einem sicheren Checkpoint pausiert: ${updated.error}\n\nÖffne die Aufgabe, um sie nach Behebung der Ursache fortzusetzen.`));
  }
  busy = false; activityText = ''; await saveWorkspace(); render();
}
function toolTitle(name: string) { return ({ create_project: 'ein Projekt erstellen', update_project: 'ein Projekt bearbeiten', create_task: 'eine Aufgabe anlegen', write_project_note: 'eine Projektnotiz schreiben' } as Record<string, string>)[name] ?? name; }

function createProject() {
  const name = window.prompt('Wie soll das Projekt heißen?'); if (!name?.trim()) return;
  const description = window.prompt('Kurzbeschreibung (optional):') ?? '';
  const project: Project = { id: makeId('project'), name: name.trim().slice(0, 100), description: description.slice(0, 1000), documents: [], createdAt: now(), updatedAt: now() };
  getWorkspace().projects.unshift(project); void saveWorkspace(); render(); toast('Projekt angelegt.');
}
function createTask() {
  const title = window.prompt('Titel der Aufgabe?'); if (!title?.trim()) return;
  const prompt = window.prompt('Was soll der Agent tun?'); if (!prompt?.trim()) return;
  const projectChoices = getWorkspace().projects;
  const projectId = selectedProjectId ?? (projectChoices.length === 1 ? projectChoices[0].id : null);
  const task: Task = { id: makeId('task'), title: title.trim().slice(0, 120), prompt: prompt.trim(), projectId, chatId: null, providerId: getWorkspace().settings.providerId, model: getWorkspace().settings.model, status: 'pending', journal: [], checkpoints: 0, history: [], pendingTools: [], toolIndex: 0, createdAt: now(), updatedAt: now() };
  getWorkspace().tasks.unshift(task); void saveWorkspace(); render();
}

function download(blob: Blob, filename: string) { const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url); }

appRoot.addEventListener('click', async (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action], [data-page], [data-prompt]'); if (!target) return;
  const action = target.dataset.action;
  const id = target.dataset.id;
  if (target.dataset.page) { navTo(target.dataset.page); return; }
  if (target.dataset.prompt) { if (page !== 'chat') navTo('chat'); if (!activeChat()) newChat(); agentMode = false; render(); const textarea = document.querySelector<HTMLTextAreaElement>('#composer-input'); if (textarea) { textarea.value = target.dataset.prompt; textarea.focus(); } return; }
  switch (action) {
    case 'new-chat': newChat(); break;
    case 'select-chat': activeChatId = id ?? null; page = 'chat'; render(); break;
    case 'toggle-agent': agentMode = !agentMode; render(); break;
    case 'go-tasks': navTo('tasks'); break;
    case 'create-project': createProject(); break;
    case 'edit-project': {
      const project = getWorkspace().projects.find((item) => item.id === id); if (!project) return;
      const value = window.prompt('Projektname ändern:', project.name); if (!value?.trim()) return;
      project.name = value.trim().slice(0, 100); project.updatedAt = now(); await saveWorkspace(); render(); break;
    }
    case 'project-chat': selectedProjectId = id ?? null; newChat(selectedProjectId); break;
    case 'create-task': createTask(); break;
    case 'run-task': { const task = getWorkspace().tasks.find((item) => item.id === id); if (!task) return; if (!workerPaired()) { toast('Verbinde zuerst den PC-Dienst.'); navTo('providers'); return; } if (!providerChoices().some((item) => item.id === (task.providerId || getWorkspace().settings.providerId))) { toast('Der gespeicherte Provider ist nicht verfügbar oder in FREE_ONLY blockiert.'); navTo('providers'); return; } await executeTask(task); break; }
    case 'pause-task': { const task = getWorkspace().tasks.find((item) => item.id === id); if (task) { task.status = 'paused'; task.updatedAt = now(); task.journal.push({ id: makeId('event'), at: now(), kind: 'status', text: 'Vom Nutzer pausiert.' }); await saveWorkspace(); render(); } break; }
    case 'stop-task': { const task = getWorkspace().tasks.find((item) => item.id === id); if (task && window.confirm('Aufgabe abbrechen? Der gespeicherte Verlauf bleibt erhalten.')) { task.status = 'cancelled'; task.updatedAt = now(); task.journal.push({ id: makeId('event'), at: now(), kind: 'status', text: 'Vom Nutzer abgebrochen.' }); await saveWorkspace(); render(); } break; }
    case 'archive-chat': { const chat = getWorkspace().chats.find((item) => item.id === id); if (chat) { chat.archived = true; chat.updatedAt = now(); await saveWorkspace(); render(); } break; }
    case 'rename-chat': { const chat = getWorkspace().chats.find((item) => item.id === id); if (!chat) return; const value = window.prompt('Gespräch umbenennen:', chat.title); if (value?.trim()) { chat.title = value.trim().slice(0, 120); chat.updatedAt = now(); await saveWorkspace(); render(); } break; }
    case 'chat-menu': { const chat = activeChat(); if (!chat) return; const actionName = window.prompt('Aktion eingeben: umbenennen, exportieren, archivieren oder löschen'); if (actionName === 'umbenennen') { const value = window.prompt('Neuer Titel:', chat.title); if (value?.trim()) chat.title = value.trim(); } else if (actionName === 'exportieren') download(new Blob([JSON.stringify(chat, null, 2)], { type: 'application/json' }), `${safeName(chat.title)}.json`); else if (actionName === 'archivieren') chat.archived = true; else if (actionName === 'löschen' && window.confirm('Gespräch endgültig löschen?')) getWorkspace().chats = getWorkspace().chats.filter((item) => item.id !== chat.id); await saveWorkspace(); if (chat.archived || actionName === 'löschen') activeChatId = null; render(); break; }
    case 'copy-message': { const message = activeChat()?.messages.find((item) => item.id === id); if (message) { await navigator.clipboard.writeText(message.text); toast('Antwort kopiert.'); } break; }
    case 'open-sidebar': document.querySelector('#sidebar')?.classList.add('open'); document.body.classList.add('nav-open'); break;
    case 'close-sidebar': document.querySelector('#sidebar')?.classList.remove('open'); document.body.classList.remove('nav-open'); break;
    case 'login': try { await login(); } catch (error) { toast(error instanceof Error ? error.message : 'Google-Anmeldung fehlgeschlagen.'); } break;
    case 'logout': await logout(); break;
    case 'account': if (window.confirm(`Abmelden von ${currentUser()?.email ?? 'Google'}?`)) await logout(); break;
    case 'pair-worker': { const field = document.querySelector<HTMLInputElement>('#worker-pair-token'); const token = field?.value.trim() ?? ''; if (!token) { toast('Verbindungscode aus dem Fenster des PC-Dienstes eingeben.'); return; } try { await pairWorker(token); if (field) field.value = ''; await refreshWorkerData(); toast('PC-Dienst verbunden.'); } catch (error) { toast(error instanceof Error ? error.message : 'Verbindung zum PC-Dienst fehlgeschlagen.'); } break; }
    case 'unpair-worker': clearPairing(); providers = []; ollamaModels = []; runningOllama = []; render(); toast('PC-Verbindung für diese Sitzung getrennt.'); break;
    case 'save-provider': await storeProviderFromForm(); break;
    case 'sync-provider-models': await synchronizeProviderModels(); break;
    case 'choose-provider-model': { const field = document.querySelector<HTMLInputElement>('#provider-model'); if (field && target.dataset.model) { field.value = target.dataset.model; await setProviderModel(target.dataset.model); } break; }
    case 'test-provider': { if (!id) return; try { const result = await testProvider(id); toast(`Verbindung erfolgreich · ${result.model}`); } catch (error) { toast(error instanceof Error ? error.message : 'Provider-Test fehlgeschlagen.'); } break; }
    case 'toggle-provider': { if (!id) return; const enabled = target.dataset.enabled === 'true'; try { await updateProvider(id, { enabled }); providers = (await getProviders()).providers; render(); toast(enabled ? 'Provider aktiviert.' : 'Provider deaktiviert.'); } catch (error) { toast(error instanceof Error ? error.message : 'Provider konnte nicht geändert werden.'); } break; }
    case 'remove-provider': { if (!id || !window.confirm('Provider und den verschlüsselten API-Key aus dem lokalen Worker entfernen?')) return; try { await removeProvider(id); providers = (await getProviders()).providers; render(); toast('Provider entfernt.'); } catch (error) { toast(error instanceof Error ? error.message : 'Provider konnte nicht entfernt werden.'); } break; }
    case 'hub-tab': hubView = target.dataset.tab === 'ollama' ? 'ollama' : 'huggingface'; render(); break;
    case 'install-ollama': await installOllamaFromForm(); break;
    case 'test-ollama': { const model = target.dataset.model; if (!model) return; try { const result = await testOllamaModel(model); await refreshWorkerData(); toast(`${model}: ${result.response || 'Test abgeschlossen'}`); } catch (error) { toast(error instanceof Error ? error.message : 'Modelltest fehlgeschlagen.'); } break; }
    case 'unload-ollama': { const model = target.dataset.model; if (!model) return; try { await unloadOllamaModel(model); await refreshWorkerData(); toast(`${model} entladen.`); } catch (error) { toast(error instanceof Error ? error.message : 'Modell konnte nicht gestoppt werden.'); } break; }
    case 'delete-ollama': { const model = target.dataset.model; if (!model || !window.confirm(`„${model}“ und die zugehörigen lokalen Modellgewichte löschen?`)) return; try { await deleteOllamaModel(model); await refreshWorkerData(); toast(`${model} gelöscht.`); } catch (error) { toast(error instanceof Error ? error.message : 'Modell konnte nicht gelöscht werden.'); } break; }
    case 'export': download(exportWorkspace(), `freiraum-workspace-${new Date().toISOString().slice(0, 10)}.json`); break;
    case 'import': document.querySelector<HTMLInputElement>('#import-file')?.click(); break;
    case 'open-file': { const project = getWorkspace().projects.find((item) => item.id === target.dataset.project); const file = project?.documents.find((item) => item.id === id); if (file) window.alert(`${file.name}\n\n${file.content}`); break; }
  }
});

function safeName(value: string) { return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'gespraech'; }

async function start() {
  setTheme(getTheme());
  await switchWorkspace(null);
  subscribe(render);
  observeAuth((user) => {
    void switchWorkspace(user?.uid ?? null);
  });
  render();
  void refreshWorkerData();
}
void start();

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (getTheme() === 'system') setTheme('system'); });

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined));
}

