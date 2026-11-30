import './style.css';
import { makeId, now, type Chat, type Message, type Project, type Task, type TaskStatus } from './types';
import { exportWorkspace, getSyncStatus, getWorkspace, replaceWorkspace, saveWorkspace, subscribe, switchWorkspace } from './store';
import { currentUser, firebaseConfigured, login, logout, observeAuth } from './firebase';
import { runAgentTask } from './agent';
import { chatWithModel, clearPairing, clearProviderLimit, connectWorker, deleteOllamaModel, getModelUsage, getOllamaLibraryVariants, getOllamaModels, getProviders, getWorkerStatus, installOllamaModel, listProviderModels, lockWorker, removeProvider, saveProvider, searchHuggingFace, searchOllamaLibrary, shutdownWorker, testOllamaModel, testProvider, unlockWorker, unloadOllamaModel, updateProvider, workerPaired, type OllamaLibraryModel, type OllamaLibraryVariant, type WorkerModelUsage, type WorkerProvider, type WorkerStatus } from './workerClient';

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
let modelUsage: WorkerModelUsage[] = [];
let setupProviderId = 'gemini';
let ollamaModels: Awaited<ReturnType<typeof getOllamaModels>>['models'] = [];
let runningOllama: Awaited<ReturnType<typeof getOllamaModels>>['running'] = [];
let hubResults: Awaited<ReturnType<typeof searchHuggingFace>>['models'] = [];
let hubQuery = '';
let hubLoading = false;
let ollamaLibraryResults: OllamaLibraryModel[] = [];
let ollamaLibraryQuery = '';
let ollamaLibraryLoading = false;
let ollamaLibraryVariants: Record<string, OllamaLibraryVariant[]> = {};
let ollamaLibraryVariantsLoading = new Set<string>();
let installProgress = '';
let installing = false;
let providerModels: Record<string, Array<{ id: string; label: string; description?: string | null; contextLength: number | null; capabilities?: unknown; freeVariant?: boolean; source: string }>> = {};
let hubView: 'huggingface' | 'ollama' | 'providers' = 'ollama';
let hubProviderId = 'gemini';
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
  const configured = workerStatus?.vault?.unlocked ? providers.filter((item) => item.configured && item.enabled && item.freeOnly && !isModelRateLimited(item.id, item.model)) : [];
  if (workerPaired() && workerStatus?.ollama.available) configured.unshift({ id: 'ollama', label: 'Ollama · lokal', model: '', enabled: true, freeOnly: true, configured: true, mode: 'local' });
  return configured;
}
function isModelRateLimited(providerId: string, model: string) { return modelUsage.some((item) => item.providerId === providerId && item.model === model && item.limitStatus === 'rate-limited'); }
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
    ${empty ? `<div class="welcome"><div class="welcome-orb">✳</div><span class="eyebrow">DEIN PRIVATER ARBEITSPLATZ</span><h1>Was möchtest du <em>angehen?</em></h1><p>Frag etwas, entwickle ein Projekt oder lass einen begrenzten Agentenlauf starten.</p>${(!workerPaired() || !providerChoices().length) ? `<article class="notice-card setup-callout"><div class="notice-icon">⌘</div><div><strong>Einrichtung noch nicht abgeschlossen</strong><p>Verbinde den lokalen Worker und trage deinen Provider-Schlüssel selbst ein. Er gehört nicht in den Chat.</p><button class="secondary-button" data-page="providers">Einrichtung öffnen</button></div></article>` : ''}<div class="suggestion-grid"><button data-prompt="Hilf mir, eine Idee in konkrete nächste Schritte zu übersetzen."><span>⌁</span><strong>Eine Idee sortieren</strong><small>Erstelle einen klaren, machbaren Plan.</small></button><button data-prompt="Lege ein Projekt für mein nächstes Vorhaben an. Frage nach dem Namen, falls du ihn nicht kennst."><span>◇</span><strong>Ein Projekt beginnen</strong><small>Struktur und Ziele festhalten.</small></button><button data-action="go-tasks"><span>☷</span><strong>Aufgaben ansehen</strong><small>Fortschritt und Checkpoints prüfen.</small></button></div></div>` : `<div class="chat-workspace"><div class="message-scroll" id="message-scroll">${messages.map(renderMessage).join('')}${busy ? `<div class="agent-live-card" role="status" aria-live="polite"><span class="agent-live-indicator" aria-hidden="true"></span><div class="agent-live-copy"><strong>${esc(activityText || 'Anfrage wird verarbeitet')}</strong><small>${esc(chosenProvider()?.label ?? 'Lokale Ausführung')} · ${esc(getWorkspace().settings.model || 'Modell wird ausgewählt')}${agentMode ? ' · Agentenlauf' : ''}</small></div></div>` : ''}</div>${linkedTask ? renderAgentPanel(linkedTask) : ''}</div>`}
    <div class="composer-wrap"><form class="composer" id="chat-form"><textarea id="composer-input" rows="1" placeholder="Schreib eine Nachricht…" aria-label="Nachricht" ${busy ? 'disabled' : ''}></textarea><div class="composer-bottom"><div class="composer-meta"><span class="composer-privacy">⌑ Deine Daten bleiben bei dir</span><span class="composer-mode ${agentMode ? 'agent-on' : ''}">${agentMode ? 'Agentenlauf' : 'Gespräch'}</span></div><button class="send-button" type="submit" ${busy ? 'disabled' : ''} aria-label="Senden">${busy ? '…' : '↑'}</button></div></form><p class="disclaimer">KI kann Fehler machen. Schreibaktionen des Agenten brauchen deine Freigabe.</p></div>
  </section>`;
}

function renderMessage(message: Message) {
  return `<article class="message ${message.role}" data-message-id="${esc(message.id)}"><div class="message-avatar">${message.role === 'assistant' ? '✳' : 'Du'}</div><div class="message-body"><div class="message-author">${message.role === 'assistant' ? 'Freiraum' : 'Du'}<time>${new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(message.createdAt))}</time></div><div class="message-content">${markdown(message.text)}</div>${message.role === 'assistant' ? `<button class="copy-message" data-action="copy-message" data-id="${esc(message.id)}">Kopieren</button>` : ''}</div></article>`;
}

function revealMessageWords(messageId: string): Promise<void> {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  const content = appRoot.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"] .message-content`);
  if (!content) return Promise.resolve();
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode as Text);
  const words: HTMLElement[] = [];
  for (const textNode of textNodes) {
    const pieces = textNode.nodeValue?.match(/\s+|[^\s]+/g) ?? [];
    if (!pieces.some((piece) => /[^\s]/.test(piece))) continue;
    const fragment = document.createDocumentFragment();
    for (const piece of pieces) {
      if (/^\s+$/.test(piece)) { fragment.append(document.createTextNode(piece)); continue; }
      if (words.length >= 900) { fragment.append(document.createTextNode(piece)); continue; }
      const word = document.createElement('span');
      word.className = 'reveal-word'; word.textContent = piece; fragment.append(word); words.push(word);
    }
    textNode.replaceWith(fragment);
  }
  if (!words.length) return Promise.resolve();
  const delay = Math.min(24, Math.max(5, 3000 / words.length));
  words.forEach((word, index) => { word.style.animationDelay = `${Math.round(index * delay)}ms`; });
  const scroll = document.querySelector<HTMLDivElement>('#message-scroll');
  scroll?.scrollTo({ top: scroll.scrollHeight, behavior: 'smooth' });
  return new Promise((resolve) => window.setTimeout(resolve, Math.min(3600, words.length * delay + 260)));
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
  const localSetup = !workerStatus
    ? 'Starte zuerst start-freiraum.bat auf dem PC, der die Modelle ausführen soll.'
    : !workerStatus.ollama.available
      ? 'Ollama wurde auf diesem PC noch nicht erkannt. Installiere und starte Ollama Desktop.'
      : 'Der PC-Dienst und Ollama sind erreichbar. Verbinde den PC einmal unter „KI einrichten“, damit die PWA Downloads auslösen kann.';
  const localMarkup = `<div class="hub-install"><div><strong>Ollama Store · lokale Modelle</strong><p>Suche im Ollama-Katalog, prüfe Varianten und gemeldete Downloadgrößen und lade ausgewählte Gewichte direkt auf diesen PC. Der Worker streamt den echten Ollama-Downloadstatus.</p></div><form class="ollama-catalog-search" id="ollama-catalog-form"><input id="ollama-catalog-query" value="${esc(ollamaLibraryQuery)}" placeholder="Modelle suchen: Qwen, Llama, GLM, Gemma…" minlength="2"/><button class="primary-button" type="submit" ${ollamaLibraryLoading || !localAvailable ? 'disabled' : ''}>${ollamaLibraryLoading ? 'Suche…' : 'Store durchsuchen'}</button></form><div class="field-help">Der Katalog stammt von Ollama.com. Die angezeigte Größe ist die dort gemeldete Variantengröße; lokaler Speicherplatz und passende Hardware müssen vor dem Download geprüft werden.</div>${!localAvailable ? `<div class="notice-card"><div class="notice-icon">⌘</div><div><strong>PC-Verbindung noch nicht bereit</strong><p>${esc(localSetup)}</p><button class="secondary-button" data-page="providers">KI einrichten</button>${workerStatus?.ollama.available ? '' : '<a class="small-button" href="https://ollama.com/download" target="_blank" rel="noreferrer">Ollama herunterladen ↗</a>'}</div></div>` : ollamaLibraryLoading ? `<div class="hub-empty">Ollama-Modellkatalog wird geladen…</div>` : ollamaLibraryResults.length ? `<div class="hub-results-head"><strong>Suchergebnisse</strong><span>${ollamaLibraryResults.length} Modelle · Ollama Library</span></div><div class="model-result-list">${ollamaLibraryResults.map((item) => renderOllamaLibraryModel(item)).join('')}</div>` : ollamaLibraryQuery.length > 1 ? `<div class="empty-side">Keine Ollama-Modelle für „${esc(ollamaLibraryQuery)}“ gefunden.</div>` : `<div class="hub-empty">Suche nach einem Modellnamen oder einer Familie. Du kannst danach eine passende Variante wählen.</div>`}<details class="manual-model-entry"><summary>Modell-ID direkt eingeben</summary><div class="install-row"><input id="ollama-model-id" placeholder="z. B. qwen3:8b" autocomplete="off"/><button class="secondary-button" data-action="install-ollama" ${installing || !localAvailable ? 'disabled' : ''}>${installing ? 'Download läuft…' : 'ID installieren'}</button></div><p>Für eine exakte ID aus der Ollama Library; die Downloadgröße wird vor dem Start nicht verifiziert.</p></details>${installProgress ? `<div class="install-progress"><span class="install-spinner"></span>${esc(installProgress)}</div>` : ''}</div><div class="hub-results-head"><strong>Auf diesem PC installiert</strong><span>${localAvailable ? `${ollamaModels.length} Modelle` : 'Ollama nicht verbunden'}</span></div>${localAvailable && ollamaModels.length ? `<div class="model-result-list">${ollamaModels.map((item) => renderLocalModel(item)).join('')}</div>` : `<div class="notice-card"><div class="notice-icon">◉</div><div><strong>${localAvailable ? 'Noch keine lokalen Modelle' : 'Ollama nicht verbunden'}</strong><p>${localAvailable ? 'Suche oben im Store nach einem Modell und installiere eine passende Variante.' : esc(localSetup)}</p>${workerStatus?.ollama.available ? '' : '<a class="small-button" href="https://ollama.com/download" target="_blank" rel="noreferrer">Ollama herunterladen ↗</a>'}</div></div>`}`;
  const huggingFaceMarkup = `<div class="hub-search"><form id="hub-search-form"><span>⌕</span><input id="hub-search" placeholder="Modellname oder Familie suchen, z. B. Qwen, GLM, Llama…" value="${esc(hubQuery)}"/><button type="submit" class="secondary-button" ${hubLoading ? 'disabled' : ''}>${hubLoading ? 'Suche…' : 'Suchen'}</button></form><div class="field-help">Katalogdaten kommen live von der Hugging Face Hub API. Größe, Lizenz und Fähigkeiten können fehlen oder vom Repository abhängen; fehlende Angaben werden als unbekannt angezeigt.</div></div>${hubResults.length ? `<div class="hub-results-head"><strong>Suchergebnisse</strong><span>${hubResults.length} Treffer · Hugging Face Hub API</span></div><div class="model-result-list">${hubResults.map((item) => `<article class="model-result"><div class="model-result-icon">◇</div><div class="model-result-main"><strong>${esc(item.id)}</strong><small>${esc(item.pipeline ?? 'Aufgabe nicht angegeben')} · ${esc(item.license ?? 'Lizenz unbekannt')} · Downloads ${item.downloads == null ? 'unbekannt' : item.downloads.toLocaleString('de-DE')}</small><div class="tag-list">${item.tags.slice(0, 4).map((tag) => `<span>${esc(tag)}</span>`).join('')}</div></div><a href="https://huggingface.co/${encodeURIComponent(item.id).replaceAll('%2F', '/')}" target="_blank" rel="noreferrer" class="small-button">Details ↗</a></article>`).join('')}</div>` : hubQuery.length > 1 && !hubLoading ? `<div class="empty-side">Keine Ergebnisse für „${esc(hubQuery)}“.</div>` : `<div class="hub-empty">Suche nach Modellfamilien oder einer konkreten Modell-ID.</div>`}<div class="hub-note">Hugging Face-Suchergebnisse sind Discovery-Daten. Sie werden nicht automatisch installiert: eine Repo-ID allein beweist weder Ollama-Kompatibilität noch Dateigröße, Lizenzfreigabe oder passende Quantisierung. Installationen erfolgen separat über eine exakte Modell-ID der Ollama Library.</div>`;
  const callableProviders = workerStatus?.vault?.unlocked ? providers.filter((item) => item.configured && item.enabled && item.freeOnly) : [];
  const availableHubProvider = callableProviders.some((item) => item.id === hubProviderId) ? hubProviderId : callableProviders[0]?.id ?? '';
  const providerModelMarkup = `<div class="hub-search"><label class="field-label" for="hub-provider-id">Provider-Modellkatalog</label><div class="model-entry"><select id="hub-provider-id" class="select-field" ${callableProviders.length ? '' : 'disabled'}>${callableProviders.map((item) => `<option value="${esc(item.id)}" ${item.id === availableHubProvider ? 'selected' : ''}>${esc(item.label)} · ${esc(item.model)}</option>`).join('') || '<option value="">Zuerst einen Provider einrichten</option>'}</select><button class="secondary-button" data-action="sync-hub-provider-models" ${!availableHubProvider ? 'disabled' : ''}>Modelle synchronisieren</button></div><div class="field-help">Die Liste wird live vom gewählten Anbieter abgerufen. Cloud-Modelle kannst du im Chat verwenden, aber nicht lokal herunterladen. OpenRouter zeigt bei FREE_ONLY nur :free-Modelle an.</div></div>${availableHubProvider && providerModels[availableHubProvider]?.length ? `<div class="hub-results-head"><strong>Vom Provider gemeldete Modelle</strong><span>${providerModels[availableHubProvider].length} Treffer</span></div><div class="model-result-list">${providerModels[availableHubProvider].map((item) => `<article class="model-result"><div class="model-result-icon">◇</div><div class="model-result-main"><strong>${esc(item.label || item.id)}</strong><small>${esc(item.id)} · Kontext ${item.contextLength == null ? 'unbekannt' : item.contextLength.toLocaleString('de-DE')} · ${esc(item.source)}</small><div class="tag-list"><span>${item.freeVariant ? 'Free-Variante gemeldet' : 'Preis/Tarif beim Provider prüfen'}</span></div>${item.description ? `<small>${esc(item.description)}</small>` : ''}${Array.isArray(item.capabilities) ? `<div class="tag-list">${item.capabilities.slice(0, 4).map((capability) => `<span>${esc(capability)}</span>`).join('')}</div>` : ''}</div><button class="small-button" data-action="use-provider-model" data-id="${esc(availableHubProvider)}" data-model="${esc(item.id)}">Im Chat verwenden</button></article>`).join('')}</div>` : `<div class="empty-state compact"><div class="empty-art">◇</div><h2>${availableHubProvider ? 'Providerkatalog noch nicht geladen' : 'Provider verbinden'}</h2><p>${availableHubProvider ? 'Synchronisiere die Modell-IDs, die dein Provider aktuell meldet.' : 'Füge OpenRouter, OpenAI, Gemini, DeepSeek, Kimi oder einen eigenen kompatiblen Endpunkt unter KI einrichten hinzu.'}</p><button class="secondary-button" data-page="providers">KI einrichten</button></div>`}`;
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">MODELLE FINDEN & VERWENDEN</span><h1>Model Hub</h1><p>Cloud-Modelle für den Chat auswählen oder lokale Modelle direkt im Ollama Store installieren.</p></div><span class="cost-policy">LOCAL FIRST</span></div>
    <div class="hub-tabs"><button class="hub-tab ${hubView === 'ollama' ? 'active' : ''}" data-action="hub-tab" data-tab="ollama">Ollama Store ${localAvailable ? `· ${ollamaModels.length} installiert` : ''}</button><button class="hub-tab ${hubView === 'providers' ? 'active' : ''}" data-action="hub-tab" data-tab="providers">Cloud-Modelle</button><button class="hub-tab ${hubView === 'huggingface' ? 'active' : ''}" data-action="hub-tab" data-tab="huggingface">Hugging Face</button></div>
    <div class="hub-hardware">${hardware ? `<span class="hardware-pill">${esc(hardware.platform)} · ${esc(hardware.architecture)}</span><span class="hardware-pill">${hardware.cores} CPU-Kerne</span><span class="hardware-pill">RAM ${formatBytes(hardware.ramTotalBytes)} (${formatBytes(hardware.ramFreeBytes)} frei)</span><span class="hardware-pill">GPU / VRAM: unbekannt</span>` : `<span class="muted">Hardwaremessung erfordert einen gekoppelten Local Worker.</span>`}</div>
    ${hubView === 'huggingface' ? huggingFaceMarkup : hubView === 'providers' ? providerModelMarkup : localMarkup}
  </section>`;
}

function renderLocalModel(item: (typeof ollamaModels)[number]) {
  const running = runningOllama.some((model) => model.name === item.name);
  return `<article class="model-result"><div class="model-result-icon local-model">◉</div><div class="model-result-main"><strong>${esc(item.name)}</strong><small>${esc(item.details?.family ?? 'Family unbekannt')} · ${esc(item.details?.parameter_size ?? 'Parameter unbekannt')} · ${esc(item.details?.quantization_level ?? 'Quantisierung unbekannt')} · ${formatBytes(item.size)}</small><div class="tag-list"><span>${running ? 'Läuft' : 'Installiert'}</span><span>${esc(item.details?.format ?? 'Format unbekannt')}</span><span>Digest ${esc(item.digest.slice(0, 12))}…</span></div></div><div class="model-actions"><button class="small-button" data-action="test-ollama" data-model="${esc(item.name)}">${running ? 'Testen' : 'Laden & testen'}</button>${running ? `<button class="small-button" data-action="unload-ollama" data-model="${esc(item.name)}">Stoppen</button>` : ''}<button class="small-button danger-small" data-action="delete-ollama" data-model="${esc(item.name)}">Löschen</button></div></article>`;
}

function renderOllamaLibraryModel(item: OllamaLibraryModel) {
  const variants = ollamaLibraryVariants[item.id] ?? [];
  const detailUrl = `https://ollama.com/library/${encodeURIComponent(item.id).replaceAll('%2F', '/')}`;
  return `<article class="ollama-store-item"><div class="ollama-store-model"><div class="model-result-icon local-model">◉</div><div class="model-result-main"><strong>${esc(item.label)}</strong><small>${esc(item.id)}${item.downloads ? ` · ${esc(item.downloads)} Downloads` : ''} · Ollama Library</small>${item.description ? `<p>${esc(item.description)}</p>` : ''}</div><div class="ollama-store-actions"><a class="small-button" href="${detailUrl}" target="_blank" rel="noreferrer">Details ↗</a><button class="small-button" data-action="load-ollama-variants" data-model="${esc(item.id)}" ${ollamaLibraryVariantsLoading.has(item.id) || installing ? 'disabled' : ''}>${ollamaLibraryVariantsLoading.has(item.id) ? 'Lade…' : variants.length ? 'Varianten aktualisieren' : 'Varianten ansehen'}</button></div></div>${variants.length ? `<div class="ollama-variant-list"><div class="variant-list-heading">Verfügbare Varianten <span>Downloadgrößen laut Ollama</span></div>${variants.map((variant) => `<div class="ollama-variant-row"><div><strong>${esc(variant.tag)}</strong><small>${esc(variant.sizeEstimate ?? 'Downloadgröße unbekannt')}${variant.contextLength ? ` · Kontext ${esc(variant.contextLength)}` : ''}</small></div><button class="small-button primary-small" data-action="install-ollama" data-model="${esc(variant.id)}" data-size="${esc(variant.sizeEstimate ?? 'unbekannt')}" ${installing || !localAvailableForInstall() ? 'disabled' : ''}>${installing ? 'Download läuft…' : 'Installieren'}</button></div>`).join('')}</div>` : ''}</article>`;
}

function localAvailableForInstall() { return Boolean(workerPaired() && workerStatus?.ollama.available); }

function renderProviders() {
  const configured = providers.filter((item) => item.configured);
  const registry = providers;
  const selected = registry.some((item) => item.id === setupProviderId) || setupProviderId === '__custom' ? setupProviderId : registry.some((item) => item.id === 'gemini') ? 'gemini' : registry[0]?.id ?? '__custom';
  setupProviderId = selected;
  const selectedConfig = registry.find((item) => item.id === selected);
  const customSelected = selected === '__custom' || Boolean(selectedConfig?.custom);
  const selectedName = selectedConfig?.label ?? '';
  const selectedBaseUrl = selectedConfig?.baseUrl ?? '';
  const zipUrl = 'https://github.com/rxplxcxd/agentix/archive/refs/heads/main.zip';
  const runtimeSetup = !workerStatus
    ? `<div class="notice-card"><div class="notice-icon">⌘</div><div><strong>PC-Dienst ist offline</strong><p>Für lokale Modelle und private API-Keys muss dein PC den PC-Dienst ausführen. Lade den Ordner herunter und starte ihn mit einem Doppelklick.</p><a class="secondary-button" href="${zipUrl}" target="_blank" rel="noreferrer">PC-Startpaket herunterladen</a><button class="small-button" data-action="refresh-worker">Verbindung erneut prüfen</button></div></div>`
    : !workerPaired()
      ? `<div class="notice-card"><div class="notice-icon">⌘</div><div><strong>PC-Dienst erreichbar</strong><p>Verbinde diese Browser-Sitzung mit einem Klick. Es ist kein Code aus einem Terminal nötig.</p><button class="primary-button" data-action="connect-worker">Diesen PC verbinden</button><button class="quiet-button" data-action="stop-worker">PC-Dienst beenden</button></div></div>`
      : !workerStatus.vault?.unlocked
        ? `<form id="vault-unlock-form"><label class="field-label" for="vault-passphrase">${workerStatus.vault?.configured ? 'Speicherpasswort' : 'Neues Speicherpasswort (mindestens 12 Zeichen)'}</label><div class="key-entry"><input id="vault-passphrase" type="password" autocomplete="${workerStatus.vault?.configured ? 'current-password' : 'new-password'}" minlength="12" required placeholder="Nur auf diesem PC gespeichert"/>${workerStatus.vault?.configured ? '' : '<input id="vault-passphrase-confirm" type="password" autocomplete="new-password" minlength="12" required placeholder="Passwort wiederholen"/>'}<button class="primary-button" type="submit">${workerStatus.vault?.configured ? 'Entsperren' : 'Speicher einrichten'}</button></div><div class="field-help">Das Passwort wird nicht gespeichert und verlässt den PC nicht. Es verschlüsselt deinen lokalen Providerspeicher.</div></form><button class="quiet-button" data-action="stop-worker">PC-Dienst beenden</button>`
        : `<div class="runtime-ready"><span class="provider-status connected"><i></i>PC verbunden</span><span class="field-help">Schlüssel werden auf diesem PC verschlüsselt gespeichert. Dieser PC muss für KI-Anfragen eingeschaltet sein.</span><button class="small-button" data-action="lock-worker">Schlüsselspeicher sperren</button><button class="small-button danger-small" data-action="stop-worker">PC-Dienst stoppen</button><button class="quiet-button" data-action="unpair-worker">Browser trennen</button></div>`;
  const modelChoices = providerModels[selected]?.length ? providerModels[selected].map((item) => `<button class="model-choice" data-action="choose-provider-model" data-model="${esc(item.id)}">${esc(item.id)}</button>`).join('') : selected === '__custom' ? 'Speichere den eigenen Anbieter zuerst, danach kannst du seine Modellliste laden.' : 'Modelle vom echten Provider-Endpunkt laden oder eine Modell-ID manuell eingeben.';
  const providerForm = workerPaired() && workerStatus?.vault?.unlocked ? `<article class="settings-card"><div class="settings-title"><div class="settings-icon">＋</div><div><h2>Provider verbinden</h2><p>Ein einheitliches Formular für Gemini, OpenAI, OpenRouter, DeepSeek, Kimi, Ollama-nahe APIs und eigene OpenAI-kompatible Endpunkte.</p></div></div><div class="provider-form"><label class="field-label" for="provider-id">Anbieter</label><select id="provider-id" class="select-field">${registry.map((item) => `<option value="${esc(item.id)}" ${item.id === selected ? 'selected' : ''}>${esc(item.label)}${item.custom ? ' · eigener Endpunkt' : ''}</option>`).join('')}<option value="__custom" ${selected === '__custom' ? 'selected' : ''}>＋ Eigener OpenAI-kompatibler Anbieter</option></select>${customSelected ? `<label class="field-label" for="provider-label">Anzeigename</label><input id="provider-label" maxlength="80" value="${esc(selectedName)}" placeholder="z. B. Mein Anbieter"/><label class="field-label" for="provider-base-url">API-Basis-URL</label><input id="provider-base-url" type="url" value="${esc(selectedBaseUrl)}" placeholder="https://api.example.com/v1"/><div class="field-help">Nur öffentliche HTTPS-Endpunkte, die OpenAI Chat Completions unterstützen. Lokale Ollama-Instanzen werden separat erkannt.</div>` : ''}<label class="field-label" for="provider-model">Modell-ID</label><div class="model-entry"><input id="provider-model" value="${esc(selectedConfig?.model ?? '')}" placeholder="Exakte Modell-ID vom Anbieter"/><button class="secondary-button" data-action="sync-provider-models" ${selected === '__custom' ? 'disabled' : ''}>Modellliste laden</button></div><div class="field-help model-choice-list" id="provider-model-list">${modelChoices}</div><label class="field-label" for="provider-key">API-Key</label><input class="provider-key" type="password" id="provider-key" autocomplete="new-password" placeholder="Key hier direkt eingeben; nie in den Chat"/><label class="checkbox-row"><input id="provider-free-only" type="checkbox" ${selectedConfig?.freeOnly ? 'checked' : ''}/><span>Ich habe beim Anbieter für genau dieses Modell geprüft, dass es kostenlos ist und kein kostenpflichtiger Tarif verwendet wird. Sonst bleibt es gesperrt.</span></label><div class="provider-actions"><button class="primary-button" data-action="save-provider">Key lokal verschlüsselt speichern</button><span class="field-help">Der Key bleibt auf diesem PC und wird nach dem Speichern nicht zurückgegeben.</span></div></div></article>` : '';
  const gemini = registry.find((item) => item.id === 'gemini');
  const geminiFallbackReady = Boolean(gemini?.configured && gemini.enabled && gemini.freeOnly && !isModelRateLimited('gemini', gemini.model));
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">EINMAL EINRICHTEN</span><h1>KI einrichten</h1><p>Keine Cloud-Rechnung: GitHub hostet die Oberfläche, dein PC führt Modelle und Agenten aus.</p></div><span class="cost-policy">FREE_ONLY</span></div>
    <article class="settings-card setup-guide"><div class="settings-title"><div class="settings-icon">①</div><div><h2>Eine App, eine Startdatei</h2><p>Der PC-Dienst ist das Programm, das die KI ausführt. Du aktivierst ihn nicht in GitHub. Dein PC muss für lange Aufgaben eingeschaltet bleiben.</p></div></div><details class="setup-details"><summary>Einmalige Vorbereitung ansehen</summary><ol class="setup-steps"><li><a href="${zipUrl}" target="_blank" rel="noreferrer">Projektdateien herunterladen</a> und entpacken.</li><li>Falls nötig, <a href="https://nodejs.org/" target="_blank" rel="noreferrer">Node.js 22</a> installieren.</li><li>Im entpackten Ordner <strong>start-freiraum.bat</strong> doppelklicken. Es startet den PC-Dienst im Hintergrund und öffnet die GitHub-PWA.</li><li>Hier auf <strong>Diesen PC verbinden</strong> klicken und ein Speicherpasswort in dieser Maske anlegen. Danach Provider-Keys in der App eintragen.</li></ol></details></article>
    <article class="settings-card"><div class="settings-title"><div class="settings-icon">⌘</div><div><h2>Dein PC</h2><p>${workerStatus ? `Erreichbar · ${esc(workerStatus.hardware.platform)} · ${esc(workerStatus.hardware.cores)} CPU-Kerne` : 'Noch nicht gestartet'}</p></div><span class="provider-status ${workerStatus ? 'connected' : ''}"><i></i>${workerStatus ? 'Online' : 'Offline'}</span></div>${workerError ? `<p class="task-error">${esc(workerError)}</p>` : ''}${runtimeSetup}</article>
    ${providerForm}
    <article class="fallback-card"><div class="fallback-symbol">↗</div><div><strong>Gemini als automatischer Fallback</strong><p>${geminiFallbackReady ? 'Aktiv: Bei einem Fehler des gewählten Modells versucht die App Gemini mit dem bestätigten Modell.' : 'Noch nicht aktiv. Gemini muss eingerichtet, aktiviert und als kostenlos bestätigt sein; erkannte Limits sperren den Fallback.'} Die App kann das verbleibende Free-Tier nicht auslesen. Für einen harten Kostenstopp darf kein Billing-Konto am Google-Cloud-Projekt hängen; das kann Freiraum nicht prüfen.</p><a href="https://aistudio.google.com/rate-limit" target="_blank" rel="noreferrer">Gemini-Limits in AI Studio ansehen ↗</a></div><span class="provider-status ${geminiFallbackReady ? 'connected' : ''}"><i></i>${geminiFallbackReady ? 'Bereit' : 'Nicht bereit'}</span></article>
    <div class="hub-results-head"><strong>Provider</strong><span>${configured.length} eingerichtet · Keys werden nie angezeigt</span></div><div class="provider-registry">${workerStatus?.ollama.available ? `<article class="provider-row"><div class="provider-icon">◉</div><div class="provider-row-main"><strong>Ollama · lokal</strong><small>Modelle auf deinem PC · ${ollamaModels.length} installiert</small></div><span class="provider-status connected"><i></i>Erreichbar</span><button class="small-button" data-page="hub">Lokale Modelle</button></article>` : ''}${registry.map((item) => { const limited = isModelRateLimited(item.id, item.model); const fallbackTag = item.id === 'gemini' && geminiFallbackReady ? ' · Gemini-Fallback' : ''; return `<article class="provider-row"><div class="provider-icon">◇</div><div class="provider-row-main"><strong>${esc(item.label)}</strong><small>${item.configured ? `Modell ${esc(item.model)} · ${item.freeOnly ? 'Kostenlos bestätigt' : 'Gesperrt bis Kosten geprüft'}${fallbackTag}` : 'Noch nicht eingerichtet'}</small></div><span class="provider-status ${item.configured && item.enabled && workerStatus?.vault?.unlocked && !limited ? 'connected' : ''}"><i></i>${limited ? 'Limit erkannt' : item.configured ? workerStatus?.vault?.unlocked ? item.enabled ? 'Aktiv' : 'Deaktiviert' : 'Tresor gesperrt' : 'Nicht eingerichtet'}</span>${item.configured ? `${item.freeOnly && item.enabled && workerStatus?.vault?.unlocked && !limited ? `<button class="small-button" data-action="test-provider" data-id="${esc(item.id)}">Testen</button>` : ''}<button class="small-button" data-action="toggle-provider" data-id="${esc(item.id)}" data-enabled="${item.enabled ? 'false' : 'true'}">${item.enabled ? 'Deaktivieren' : 'Aktivieren'}</button><button class="small-button danger-small" data-action="remove-provider" data-id="${esc(item.id)}">Entfernen</button>` : ''}</article>`; }).join('')}</div>
    <div class="provider-note">Gemini/Google AI Studio, OpenAI-kompatible Anbieter (OpenRouter, OpenAI, DeepSeek, Kimi und eigene HTTPS-Endpunkte) sowie Ollama lokal. Modelle werden dynamisch vom jeweiligen Anbieter geladen; Cloud-Modelle können nicht auf den PC heruntergeladen werden. <a href="https://github.com/rxplxcxd/agentix/blob/main/REQUIREMENTS.md" target="_blank" rel="noreferrer">Einrichtung und Grenzen</a>.</div>
  </section>`;
}

function renderResources() {
  const workspace = getWorkspace();
  const active = workspace.tasks.filter((task) => task.status === 'running').length;
  const usageRows = modelUsage.map((item) => {
    const label = providers.find((provider) => provider.id === item.providerId)?.label ?? item.providerId;
    const limited = item.limitStatus === 'rate-limited';
    const tokenCounts = item.tokenUsageReported ? `<span><strong>${item.inputTokens.toLocaleString('de-DE')}</strong> Input-Tokens</span><span><strong>${item.outputTokens.toLocaleString('de-DE')}</strong> Output-Tokens</span>` : '<span>Tokenwerte vom Anbieter nicht geliefert</span>';
    return `<article class="model-usage-row"><div class="model-usage-title"><div><strong>${esc(label)}</strong><small>${esc(item.model)}</small></div><span class="provider-status ${limited ? '' : 'connected'}"><i></i>${limited ? 'Limit erkannt · pausiert' : 'Kontingent beim Anbieter prüfen'}</span></div><div class="model-usage-stats"><span><strong>${item.requests.toLocaleString('de-DE')}</strong> Anfragen</span><span><strong>${item.successful.toLocaleString('de-DE')}</strong> erfolgreich</span>${tokenCounts}<span>Zuletzt ${item.lastUsedAt ? esc(new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(item.lastUsedAt))) : 'nie'}</span></div>${limited ? `<p class="usage-error">${esc(item.lastError ?? 'Providerlimit gemeldet.')} Limits beim Anbieter prüfen, dann die Erkennung zurücksetzen.</p><button class="small-button" data-action="clear-provider-limit" data-id="${esc(item.providerId)}" data-model="${esc(item.model)}">Limit erneut prüfen erlauben</button>` : ''}</article>`;
  }).join('');
  const workerUsage = workerPaired() && workerStatus?.vault?.unlocked
    ? `<div class="model-usage-list">${usageRows || '<div class="empty-side">Noch keine Modellanfragen über diesen PC-Dienst gemessen.</div>'}</div>`
    : `<div class="empty-side">Verbinde und entsperre den PC-Dienst, damit die App die lokal gemessene Nutzung anzeigen kann.</div>`;
  return `<section class="content-narrow"><div class="page-heading"><div><span class="eyebrow">KOSTEN & KONTINGENTE</span><h1>Ressourcen</h1><p>Messwerte aus echten Modellantworten; Anbieterlimits werden niemals geschätzt.</p></div><span class="cost-policy">FREE_ONLY</span></div><div class="metric-grid"><article class="metric-card"><small>Aktive Agenten</small><strong>${active}</strong><span>Im aktuellen Browser</span></article><article class="metric-card"><small>Aufgaben gesamt</small><strong>${workspace.tasks.length}</strong><span>Im Workspace</span></article><article class="metric-card"><small>Modelle gemessen</small><strong>${modelUsage.length}</strong><span>Auf diesem PC-Dienst</span></article><article class="metric-card"><small>API-Kosten</small><strong>Unbekannt</strong><span>Kein Billing-Endpunkt verbunden</span></article></div>${workerStatus ? `<article class="resource-provider"><div class="resource-name"><span class="provider-icon">⌘</span><div><strong>Lokaler PC</strong><small>Werte direkt vom PC-Dienst / Node.js OS API</small></div></div><div class="provider-details"><div><small>CPU</small><strong>${esc(workerStatus.hardware.cpu)} · ${workerStatus.hardware.cores} Kerne</strong></div><div><small>RAM</small><strong>${formatBytes(workerStatus.hardware.ramFreeBytes)} frei von ${formatBytes(workerStatus.hardware.ramTotalBytes)}</strong></div><div><small>GPU</small><strong>${esc(workerStatus.hardware.gpu)}</strong></div><div><small>VRAM</small><strong>${workerStatus.hardware.vramBytes == null ? 'Unbekannt' : formatBytes(workerStatus.hardware.vramBytes)}</strong></div></div><p>CPU/RAM sind aktuelle Messungen. GPU-/VRAM-Telemetrie ist noch nicht angeschlossen.</p></article>` : `<article class="notice-card"><div class="notice-icon">⌘</div><div><strong>PC-Dienst nicht verbunden</strong><p>CPU, RAM und lokaler Modellstatus sind ohne laufenden PC-Dienst unbekannt.</p></div></article>`}<article class="resource-provider quota-card"><div class="resource-name"><span class="provider-icon">◈</span><div><strong>Modellnutzung auf diesem PC</strong><small>Token- und Anfragezähler dieses Dienstes; keine Inhalte oder Keys werden protokolliert.</small></div><a class="small-button" href="https://aistudio.google.com/rate-limit" target="_blank" rel="noreferrer">Gemini-Limits prüfen ↗</a></div>${workerUsage}<p class="quota-note">Gemini und andere Anbieter setzen Limits je Modell und Projekt. Die App kann Antworten und gemeldete Tokens dieser Installation zählen, aber keine externe Kontonutzung oder den verbleibenden Free-Tier abrufen. Bei HTTP 429 wird das betreffende Modell pausiert; manuelle Freigabe folgt erst nach Prüfung im Anbieter-Dashboard.</p></article><div class="resource-footnote">Cloud-Modelle laufen beim jeweiligen Provider und sind nicht lokal installierbar. Lokale Modelle verwaltest du über Ollama im Model Hub.</div></section>`;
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
  document.querySelector<HTMLFormElement>('#ollama-catalog-form')?.addEventListener('submit', (event) => { event.preventDefault(); const value = document.querySelector<HTMLInputElement>('#ollama-catalog-query')?.value.trim() ?? ''; void performOllamaLibrarySearch(value); });
  const providerSelector = document.querySelector<HTMLSelectElement>('#provider-id');
  if (providerSelector) providerSelector.addEventListener('change', () => { setupProviderId = providerSelector.value; render(); });
  document.querySelector<HTMLSelectElement>('#hub-provider-id')?.addEventListener('change', (event) => { hubProviderId = (event.target as HTMLSelectElement).value; render(); });
  document.querySelector<HTMLFormElement>('#vault-unlock-form')?.addEventListener('submit', (event) => { event.preventDefault(); void unlockLocalVault(); });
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
      try { modelUsage = (await getModelUsage()).models; } catch { modelUsage = []; }
      if (workerStatus.ollama.available) {
        const local = await getOllamaModels(); ollamaModels = local.models; runningOllama = local.running;
      } else { ollamaModels = []; runningOllama = []; }
      const choices = providerChoices();
      if (!choices.some((item) => item.id === getWorkspace().settings.providerId)) {
        const preferred = choices.find((item) => item.id === 'gemini') ?? choices[0];
        if (preferred) { getWorkspace().settings.providerId = preferred.id; getWorkspace().settings.model = preferred.model || (preferred.id === 'ollama' ? ollamaModels[0]?.name ?? '' : ''); await saveWorkspace(); }
      }
    } else { providers = []; modelUsage = []; ollamaModels = []; runningOllama = []; }
  } catch (error) {
    workerStatus = null;
    workerError = error instanceof Error ? error.message : 'PC-Dienst nicht erreichbar.';
    if (workerPaired()) { providers = []; modelUsage = []; }
  }
  render();
}

async function performHubSearch(query: string) {
  hubQuery = query; hubLoading = true; render();
  try { const result = await searchHuggingFace(query); hubResults = result.models; }
  catch (error) { hubResults = []; toast(error instanceof Error ? error.message : 'Modellsuche fehlgeschlagen.'); }
  finally { hubLoading = false; render(); }
}

async function performOllamaLibrarySearch(query: string) {
  ollamaLibraryQuery = query; ollamaLibraryLoading = true; ollamaLibraryResults = []; render();
  try {
    const result = await searchOllamaLibrary(query); ollamaLibraryResults = result.models;
    ollamaLibraryVariants = {};
  } catch (error) { ollamaLibraryResults = []; toast(error instanceof Error ? error.message : 'Ollama Store-Suche fehlgeschlagen.'); }
  finally { ollamaLibraryLoading = false; render(); }
}

async function loadOllamaLibraryVariants(model: string) {
  ollamaLibraryVariantsLoading.add(model); render();
  try {
    const result = await getOllamaLibraryVariants(model); ollamaLibraryVariants[model] = result.variants;
    if (!result.variants.length) toast(`Ollama hat keine Varianten für ${model} gemeldet.`);
  } catch (error) { toast(error instanceof Error ? error.message : 'Modellvarianten konnten nicht geladen werden.'); }
  finally { ollamaLibraryVariantsLoading.delete(model); render(); }
}

async function storeProviderFromForm() {
  let id = document.querySelector<HTMLSelectElement>('#provider-id')?.value ?? '';
  const model = document.querySelector<HTMLInputElement>('#provider-model')?.value.trim() ?? '';
  const apiKey = document.querySelector<HTMLInputElement>('#provider-key')?.value ?? '';
  const freeOnly = document.querySelector<HTMLInputElement>('#provider-free-only')?.checked ?? false;
  let label: string | undefined;
  let baseUrl: string | undefined;
  if (id === '__custom') {
    label = document.querySelector<HTMLInputElement>('#provider-label')?.value.trim() ?? '';
    baseUrl = document.querySelector<HTMLInputElement>('#provider-base-url')?.value.trim() ?? '';
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 35) || 'api';
    id = `custom_${slug}_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
  } else if (providers.find((item) => item.id === id)?.custom) {
    label = document.querySelector<HTMLInputElement>('#provider-label')?.value.trim() ?? '';
    baseUrl = document.querySelector<HTMLInputElement>('#provider-base-url')?.value.trim() ?? '';
  }
  if (!id || !model || !apiKey) { toast('Anbieter, Modell-ID und API-Key ausfüllen.'); return; }
  if (id.startsWith('custom_') && (!label || !baseUrl)) { toast('Für einen eigenen Anbieter sind Name und öffentliche HTTPS-API-Basis-URL erforderlich.'); return; }
  if (!freeOnly && !window.confirm('Ohne Bestätigung des Gratiszugangs bleibt der Provider in FREE_ONLY blockiert. Trotzdem lokal verschlüsselt speichern?')) return;
  try {
    await saveProvider({ id, model, apiKey, freeOnly, ...(label ? { label } : {}), ...(baseUrl ? { baseUrl } : {}) });
    const input = document.querySelector<HTMLInputElement>('#provider-key'); if (input) input.value = '';
    providers = (await getProviders()).providers;
    setupProviderId = id;
    if (!providerChoices().some((item) => item.id === getWorkspace().settings.providerId) || !getWorkspace().settings.providerId) {
      getWorkspace().settings.providerId = id; getWorkspace().settings.model = model; await saveWorkspace();
    }
    if (id === 'gemini') { getWorkspace().settings.providerId = 'gemini'; getWorkspace().settings.model = model; await saveWorkspace(); }
    modelUsage = (await getModelUsage()).models;
    toast('Provider auf diesem PC verschlüsselt gespeichert. Der API-Key wurde nicht zurückgegeben.'); render();
  } catch (error) { toast(error instanceof Error ? error.message : 'Provider konnte nicht gespeichert werden.'); }
}

async function unlockLocalVault() {
  const passphrase = document.querySelector<HTMLInputElement>('#vault-passphrase')?.value ?? '';
  const confirm = document.querySelector<HTMLInputElement>('#vault-passphrase-confirm')?.value;
  if (!workerStatus) { toast('PC-Dienst ist offline.'); return; }
  if (!workerStatus.vault?.configured && passphrase !== confirm) { toast('Die beiden Passwörter stimmen nicht überein.'); return; }
  try {
    await unlockWorker(passphrase);
    const field = document.querySelector<HTMLInputElement>('#vault-passphrase'); if (field) field.value = '';
    const confirmField = document.querySelector<HTMLInputElement>('#vault-passphrase-confirm'); if (confirmField) confirmField.value = '';
    await refreshWorkerData(); toast('Lokaler Schlüsselspeicher entsperrt.');
  } catch (error) { toast(error instanceof Error ? error.message : 'Schlüsselspeicher konnte nicht geöffnet werden.'); }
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

async function installOllamaFromForm(selectedModel?: string, sizeEstimate?: string) {
  const input = document.querySelector<HTMLInputElement>('#ollama-model-id'); const model = selectedModel?.trim() || input?.value.trim() || '';
  if (!model) { toast('Gib eine exakte Modell-ID aus der Ollama Library ein.'); return; }
  if (!workerPaired()) { toast('Verbinde zuerst den PC-Dienst unter KI einrichten.'); return; }
  if (!window.confirm(`Ollama soll „${model}“ aus der Ollama Library herunterladen. Gemeldete Downloadgröße: ${sizeEstimate ?? 'unbekannt'}. Prüfe freien Speicher und Hardware vor dem Start. Fortfahren?`)) return;
  installing = true; installProgress = 'Warte auf Ollama…'; render();
  try {
    await installOllamaModel(model, (status, completed, total) => { installProgress = total ? `${status} · ${formatBytes(completed)} / ${formatBytes(total)} (${Math.floor(completed! / total * 100)}%)` : status; render(); });
    installProgress = 'Ollama meldet den Pull als abgeschlossen.'; getWorkspace().settings.providerId = 'ollama'; getWorkspace().settings.model = model; await saveWorkspace(); await refreshWorkerData(); toast('Modell installiert und für den Chat ausgewählt.');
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
  busy = true; activityText = `Anfrage an ${provider.label} wird gesendet`; render();
  if (agentMode) await sendAgent(chat, prompt);
  else await sendRegular(chat);
  busy = false; activityText = ''; render();
}

async function sendRegular(chat: Chat) {
  try {
    const history = chat.messages.slice(-20).map((message) => ({ role: message.role, content: message.text }));
    activityText = `Warte auf Antwort von ${chosenProvider()?.label ?? 'deinem Modell'}…`; render();
    const result = await chatWithModel({ providerId: getWorkspace().settings.providerId, model: getWorkspace().settings.model, history });
    if (!result.text) throw new Error('Das Modell hat keine Textantwort geliefert.');
    const answer = result.fallbackNotice ? `${result.text}\n\n*${result.fallbackNotice}*` : result.text;
    const message = makeMessage('assistant', answer);
    updateChat(chat, message); await saveWorkspace();
    activityText = 'Antwort empfangen · wird eingeblendet'; render();
    await revealMessageWords(message.id);
    try { modelUsage = (await getModelUsage()).models; } catch { /* Usage remains unavailable while the local worker is offline. */ }
  } catch (error) { try { modelUsage = (await getModelUsage()).models; } catch { /* The usage service is unavailable while the worker is offline. */ } updateChat(chat, makeMessage('assistant', `Die Anfrage konnte nicht abgeschlossen werden.\n\n${error instanceof Error ? error.message : 'Unbekannter Fehler'}`)); await saveWorkspace(); }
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
  let resultMessageId: string | null = null;
  busy = true; activityText = 'Agentenlauf wird gestartet…'; render();
  await runAgentTask(task.id, task.providerId, task.model, {
    activity: (text) => { activityText = text; render(); },
    approve: async (call) => {
      const summary = Object.entries(call.args).map(([key, value]) => `${key}: ${typeof value === 'string' ? value.slice(0, 220) : JSON.stringify(value)}`).join('\n');
      return await approvalPrompt(call.name, summary);
    },
    final: (text) => { if (target) { const message = makeMessage('assistant', text); updateChat(target, message); resultMessageId = message.id; } void saveWorkspace(); },
  });
  try { modelUsage = (await getModelUsage()).models; } catch { /* Keep the last verified usage snapshot. */ }
  if (target && task.status !== 'completed') {
    const updated = getWorkspace().tasks.find((item) => item.id === task.id)!;
    if (updated.status === 'paused' && updated.error) { const message = makeMessage('assistant', `Der Agent hat an einem sicheren Checkpoint pausiert: ${updated.error}\n\nÖffne die Aufgabe, um sie nach Behebung der Ursache fortzusetzen.`); updateChat(target, message); resultMessageId = message.id; }
  }
  if (resultMessageId) { activityText = task.status === 'completed' ? 'Aufgabe abgeschlossen · Ergebnis wird eingeblendet' : 'Checkpoint gespeichert · Status wird eingeblendet'; await saveWorkspace(); render(); await revealMessageWords(resultMessageId); }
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
    case 'refresh-worker': await refreshWorkerData(); toast(workerStatus ? 'PC-Dienst ist erreichbar.' : workerError); break;
    case 'connect-worker': try { await connectWorker(); await refreshWorkerData(); toast('PC verbunden.'); } catch (error) { toast(error instanceof Error ? error.message : 'PC konnte nicht verbunden werden.'); } break;
    case 'lock-worker': try { await lockWorker(); await refreshWorkerData(); toast('Schlüsselspeicher gesperrt.'); } catch (error) { toast(error instanceof Error ? error.message : 'Speicher konnte nicht gesperrt werden.'); } break;
    case 'unpair-worker': try { if (workerPaired()) await lockWorker(); } catch { /* The PC service may already be offline. */ } clearPairing(); providers = []; modelUsage = []; ollamaModels = []; runningOllama = []; await refreshWorkerData(); toast('PC-Verbindung für diese Sitzung getrennt.'); break;
    case 'stop-worker': if (window.confirm('PC-Dienst wirklich beenden? Laufende lokale Modellanfragen werden getrennt.')) { try { if (!workerPaired()) await connectWorker(); await shutdownWorker(); clearPairing(); providers = []; modelUsage = []; ollamaModels = []; runningOllama = []; await new Promise((resolve) => window.setTimeout(resolve, 250)); await refreshWorkerData(); toast('PC-Dienst wurde beendet.'); } catch (error) { toast(error instanceof Error ? error.message : 'PC-Dienst konnte nicht beendet werden.'); } } break;
    case 'save-provider': await storeProviderFromForm(); break;
    case 'sync-provider-models': await synchronizeProviderModels(); break;
    case 'choose-provider-model': { const field = document.querySelector<HTMLInputElement>('#provider-model'); if (field && target.dataset.model) { field.value = target.dataset.model; await setProviderModel(target.dataset.model); } break; }
    case 'test-provider': { if (!id) return; try { const result = await testProvider(id); modelUsage = (await getModelUsage()).models; render(); toast(`Verbindung erfolgreich · ${result.model}`); } catch (error) { try { modelUsage = (await getModelUsage()).models; render(); } catch { /* Keep the current status if the worker is offline. */ } toast(error instanceof Error ? error.message : 'Provider-Test fehlgeschlagen.'); } break; }
    case 'toggle-provider': { if (!id) return; const enabled = target.dataset.enabled === 'true'; try { await updateProvider(id, { enabled }); providers = (await getProviders()).providers; render(); toast(enabled ? 'Provider aktiviert.' : 'Provider deaktiviert.'); } catch (error) { toast(error instanceof Error ? error.message : 'Provider konnte nicht geändert werden.'); } break; }
    case 'clear-provider-limit': { const model = target.dataset.model; if (!id || !model || !window.confirm(`Providerstatus für „${model}“ zurücksetzen? Die App prüft das Kontingent nicht selbst. Stelle vorher im Anbieter-Dashboard sicher, dass die Nutzung wieder möglich ist.`)) return; try { await clearProviderLimit(id, model); modelUsage = (await getModelUsage()).models; render(); toast('Limitstatus zurückgesetzt. Beim nächsten Aufruf wird die Verfügbarkeit erneut geprüft.'); } catch (error) { toast(error instanceof Error ? error.message : 'Limitstatus konnte nicht zurückgesetzt werden.'); } break; }
    case 'remove-provider': { if (!id || !window.confirm('Provider und den verschlüsselten API-Key von diesem PC entfernen?')) return; try { await removeProvider(id); providers = (await getProviders()).providers; render(); toast('Provider entfernt.'); } catch (error) { toast(error instanceof Error ? error.message : 'Provider konnte nicht entfernt werden.'); } break; }
    case 'hub-tab': hubView = target.dataset.tab === 'ollama' ? 'ollama' : target.dataset.tab === 'providers' ? 'providers' : 'huggingface'; render(); break;
    case 'sync-hub-provider-models': { const providerId = document.querySelector<HTMLSelectElement>('#hub-provider-id')?.value; if (!providerId) return; hubProviderId = providerId; try { providerModels[providerId] = (await listProviderModels(providerId)).models; render(); toast(`${providerModels[providerId].length} verfügbare Modell-IDs vom Provider geladen.`); } catch (error) { toast(error instanceof Error ? error.message : 'Provider-Modellliste konnte nicht geladen werden.'); } break; }
    case 'load-ollama-variants': { const model = target.dataset.model; if (model) await loadOllamaLibraryVariants(model); break; }
    case 'use-provider-model': { const provider = providers.find((item) => item.id === id); const model = target.dataset.model; if (!provider || !model) return; getWorkspace().settings.providerId = provider.id; getWorkspace().settings.model = model; await saveWorkspace(); navTo('chat'); toast(`${provider.label} · ${model} für den Chat ausgewählt.`); break; }
    case 'install-ollama': await installOllamaFromForm(target.dataset.model, target.dataset.size); break;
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
  window.addEventListener('load', () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    if (hadController) navigator.serviceWorker.addEventListener('controllerchange', () => toast('Freiraum wurde aktualisiert. Lade die Seite neu, um die neue Version zu verwenden.'), { once: true });
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).then((registration) => {
      void registration.update().catch(() => undefined);
    }).catch(() => undefined);
  });
}

