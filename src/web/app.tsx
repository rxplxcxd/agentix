import { signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { navigate, route, useMedia } from './hooks';
import { authErrorMessage, completeGoogleRedirect, firebaseConfigured, googleRedirectUri, resetPassword, signInEmail, signInGoogle, signInGoogleRedirect, signOutUser } from './services/firebase';
import { resumeStalledRuns } from './services/runs';
import { chatLimit, loadMoreChats, chats, cloud, dataError, db, effectiveSettings, integrations, lockVault, online, runs, saveSettings, secrets, dismissToast, toast, toasts, user, vaultBlob, type Toast } from './state';
import type { Chat } from '../core/types';
import { Icon } from './ui/icons';
import { BootScreen } from './ui/boot';
import { Button, Field, Menu, MenuItem, Sheet, useConfirm } from './ui/primitives';
import { useLongPress } from './ui/longPress';
import { deleteChat } from './services/chatAdmin';
import { errorMessage } from '../core/util';
import { SECTION_BY_PAGE, SettingsHome, SettingsShell, type SettingsSection } from './views/settingsShell';
import { ChatView } from './views/chat';
import { lazy, Suspense } from 'preact/compat';
import { SettingsView, VaultUnlock } from './views/settings';
import { ExtensionsView } from './views/extensions';

// Selten genutzte Bereiche werden erst bei Bedarf geladen (schnellerer Start auf dem iPhone).
const pages = () => import('./views/pages');
const ProjectsView = lazy(() => pages().then((module) => module.ProjectsView));
const AgentsView = lazy(() => pages().then((module) => module.AgentsView));
const TasksView = lazy(() => pages().then((module) => module.TasksView));
const ToolsView = lazy(() => pages().then((module) => module.ToolsView));
const FilesView = lazy(() => pages().then((module) => module.FilesView));
const AutomationsView = lazy(() => pages().then((module) => module.AutomationsView));
const HubView = lazy(() => import('./views/hub').then((module) => module.HubView));
const ResourcesView = lazy(() => import('./views/resources').then((module) => module.ResourcesView));
const SetupView = lazy(() => import('./views/setup').then((module) => module.SetupView));
const CommandPalette = lazy(() => import('./views/palette').then((module) => module.CommandPalette));
const WelcomeView = lazy(() => import('./views/welcome').then((module) => module.WelcomeView));
const IntegrationsView = lazy(() => import('./views/integrations').then((module) => module.IntegrationsView));

// Navigation nach dem Vorbild großer KI-Plattformen: oben Aktionen, wenige Hauptbereiche, darunter der Chatverlauf
// nach Datum, unten das Konto mit allem Weiteren (Einstellungen, Modelle, Ressourcen, Einrichtung).
const PRIMARY = [
  { page: 'tasks', label: 'Agenten', icon: 'agent', match: ['tasks', 'agents'] },
  { page: 'projects', label: 'Projekte', icon: 'folder', match: ['projects'] },
  { page: 'files', label: 'Dateien', icon: 'file', match: ['files'] },
  { page: 'integrations', label: 'Integrationen', icon: 'blocks', match: ['integrations'] },
];
const SETTINGS_PAGES = ['settings', 'hub', 'tools', 'automations', 'resources', 'setup'];
const RAIL_KEY = 'agentix-rail';
function readFlag(key: string) { try { return localStorage.getItem(key) === '1'; } catch { return false; } }
function writeFlag(key: string, value: boolean) { try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* privat */ } }

/** Chats nach Datum gruppieren (Heute, Gestern, Letzte 7 Tage, Letzte 30 Tage, Monate). */
function groupChats(list: Chat[], now = new Date()) {
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groups = new Map<string, Chat[]>();
  for (const chat of list) {
    const at = Date.parse(chat.lastMessageAt) || 0;
    const label = at >= startOfDay ? 'Heute' : at >= startOfDay - 86_400_000 ? 'Gestern' : at >= startOfDay - 7 * 86_400_000 ? 'Letzte 7 Tage' : at >= startOfDay - 30 * 86_400_000 ? 'Letzte 30 Tage' : new Date(at).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
    groups.set(label, [...(groups.get(label) ?? []), chat]);
  }
  return [...groups.entries()];
}

function ChatItem({ chat, active, onOpen, onDelete }: { chat: Chat; active: boolean; onOpen: () => void; onDelete: (chat: Chat) => void }) {
  const [renaming, setRenaming] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const press = useLongPress(() => more.current?.click());
  const [title, setTitle] = useState(chat.title);
  const live = runs.value.some((run) => run.chatId === chat.id && run.status === 'running');
  const save = async () => { setRenaming(false); const next = title.trim().slice(0, 120); if (next && next !== chat.title) await db.value?.update(`chats/${chat.id}`, { title: next }); };
  if (renaming) return <form class="chat-item renaming" onSubmit={(event) => { event.preventDefault(); void save(); }}><input value={title} autoFocus aria-label="Chat umbenennen" onInput={(event) => setTitle((event.target as HTMLInputElement).value)} onBlur={() => void save()} onKeyDown={(event) => { if (event.key === 'Escape') { setTitle(chat.title); setRenaming(false); } }} /></form>;
  return (
    <div class={`chat-item ${active ? 'active' : ''}`}>
      <button type="button" class="chat-open" onClick={() => { if (!press.consumed()) onOpen(); }} title={chat.title} onPointerDown={press.onPointerDown} onPointerMove={press.onPointerMove} onPointerUp={press.onPointerUp} onPointerCancel={press.onPointerCancel} onPointerLeave={press.onPointerLeave} onContextMenu={press.onContextMenu}>{live ? <span class="run-orb running" aria-label="Agent arbeitet" /> : null}<span class="clamp1">{chat.title}</span></button>
      <Menu label={`Aktionen für ${chat.title}`} placement="bottom-end" class="chat-menu" trigger={({ open, toggle }) => <button type="button" ref={more} class={`chat-more ${open ? 'open' : ''}`} aria-label={`Optionen für ${chat.title}`} onClick={toggle}><Icon name="more" size={16} /></button>}>
        {(close) => <>
          <MenuItem icon="pen" onSelect={() => { close(); setTitle(chat.title); setRenaming(true); }}>Umbenennen</MenuItem>
          <MenuItem icon="archive" onSelect={() => { close(); void db.value?.update(`chats/${chat.id}`, { archived: true }).then(() => { toast('Chat archiviert.', 'success'); if (active) navigate('chat'); }); }}>Archivieren</MenuItem>
          <MenuItem icon="trash" danger onSelect={() => { close(); onDelete(chat); }}>Löschen</MenuItem>
        </>}
      </Menu>
    </div>
  );
}

/** Meldung: kurzer Titel, eine Zeile Erklärung, Technisches aufklappbar (kopierbar). */
function ToastView({ item }: { item: Toast }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div class={`toast toast-${item.tone} ${item.text || item.details ? 'rich' : ''} ${open ? 'open' : ''}`} role={item.tone === 'error' ? 'alert' : undefined}>
      <Icon name={item.tone === 'error' ? 'alert' : item.tone === 'success' ? 'check' : 'info'} size={15} />
      <div class="toast-body">
        <strong class="toast-title">{item.title}</strong>
        {item.text ? <span class="toast-text">{item.text}</span> : null}
        {item.details ? <button type="button" class="toast-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Weniger' : 'Details'}</button> : null}
        {item.details && open ? <div class="toast-details"><p>{item.details}</p><button type="button" class="toast-more" onClick={() => void navigator.clipboard?.writeText(item.details!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{copied ? 'Kopiert' : 'Kopieren'}</button></div> : null}
      </div>
      {item.tone === 'error' || open ? <button type="button" class="toast-close" aria-label="Meldung schließen" onClick={() => dismissToast(item.id)}><Icon name="close" size={13} /></button> : null}
    </div>
  );
}

/** Konto unten in der Seitenleiste: öffnet das Menü mit Einstellungen, Bereichen und Darstellung. */
function AccountMenu({ onNavigate, onLogin, onVault, compact }: { onNavigate: () => void; onLogin: () => void; onVault: () => void; compact: boolean }) {
  const u = user.value;
  const go = (page: string, id?: string) => { navigate(page, id); onNavigate(); };
  const name = u?.displayName || u?.email?.split('@')[0] || 'Gast';
  const settings = effectiveSettings.value;
  return (
    <Menu label="Konto" placement="top-start" class="account-wrap" trigger={({ open, toggle }) => (
      <button type="button" class={`account-btn ${open ? 'open' : ''}`} onClick={toggle} aria-label="Konto und Einstellungen" aria-expanded={open}>
        <span class="avatar">{u?.photoURL ? <img src={u.photoURL} alt="" /> : name.slice(0, 1).toUpperCase()}</span>
        {!compact ? <span class="account-text"><strong class="clamp1">{name}</strong><small>{u ? 'Kostenlos · ohne Abo' : 'Nur auf diesem Gerät'}</small></span> : null}
        {!compact ? <Icon name="updown" size={15} class="account-chev" /> : null}
      </button>
    )}>
      {(close) => <>
        {u?.email ? <div class="menu-head">{u.email}</div> : null}
        <MenuItem icon="settings" onSelect={() => { close(); go('settings', 'general'); }}>Einstellungen</MenuItem>
        <MenuItem icon="user" onSelect={() => { close(); go('settings', 'personal'); }}>Personalisierung</MenuItem>
        <MenuItem icon="brain" onSelect={() => { close(); go('hub'); }}>Modelle</MenuItem>
        <MenuItem icon="gauge" onSelect={() => { close(); go('resources'); }}>Ressourcen & Limits</MenuItem>
        <MenuItem icon="tool" onSelect={() => { close(); go('setup'); }}>Einrichtung</MenuItem>
        <div class="menu-sep" />
        <div class="menu-theme" role="radiogroup" aria-label="Farbschema">{(['system', 'light', 'dark'] as const).map((theme) => <button type="button" key={theme} role="radio" aria-checked={settings.theme === theme} class={settings.theme === theme ? 'active' : ''} onClick={() => void saveSettings({ theme })}>{theme === 'system' ? 'System' : theme === 'light' ? 'Hell' : 'Dunkel'}</button>)}</div>
        {vaultBlob.value || cloud.value ? <MenuItem icon={secrets.value ? 'lock' : 'unlock'} onSelect={() => { close(); if (secrets.value) { lockVault(); toast('Tresor gesperrt.', 'success'); } else onVault(); }}>{secrets.value ? 'Tresor sperren' : 'Tresor entsperren'}</MenuItem> : null}
        <MenuItem icon="help" onSelect={() => { close(); go('welcome'); }}>Einführung ansehen</MenuItem>
        {u || firebaseConfigured() ? <div class="menu-sep" /> : null}
        {u ? <MenuItem icon="logout" onSelect={() => { close(); void signOutUser(); }}>Abmelden</MenuItem> : firebaseConfigured() ? <MenuItem icon="user" onSelect={() => { close(); onLogin(); }}>Anmelden</MenuItem> : null}
      </>}
    </Menu>
  );
}

const googleSetupHint = signal(false);
export function AuthSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<'login' | 'create'>('login');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [info, setInfo] = useState<string | null>(null);
  const standalone = typeof window !== 'undefined' && (window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(null); try { await fn(); onClose(); } catch (err) { setError(authErrorMessage(err)); } finally { setBusy(false); } };
  return (
    <Sheet open={open} title="Anmelden" onClose={onClose}>
      <p class="muted">Mit Anmeldung werden Chats, Aufträge und Checkpoints dauerhaft in deinem Firebase-Projekt gespeichert – getrennt pro Konto. Cloud-Worker arbeiten weiter, wenn die App geschlossen ist.</p>
      <Button variant="primary" icon="user" loading={busy} onClick={() => void run(standalone ? signInGoogleRedirect : signInGoogle)} class="block">Mit Google anmelden</Button>
      {standalone || googleSetupHint.value ? <details class="run-note" open={googleSetupHint.value}><summary>Google zeigt „redirect_uri_mismatch“?</summary><span>Einmalig nötig: In der <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer">Google Cloud Console → Anmeldedaten</a> (Projekt deiner Firebase-App) den OAuth-Client „Web client (auto created by Google Service)“ öffnen und unter „Autorisierte Weiterleitungs-URIs“ <code>{googleRedirectUri()}</code> hinzufügen, speichern, 1–5 Minuten warten.</span></details> : null}
      {typeof navigator !== 'undefined' && /AgentixApp/.test(navigator.userAgent) ? <p class="run-note"><Icon name="info" size={15} /> In der installierten App blockiert Google die Anmeldung teilweise. Falls das passiert: mit E-Mail anmelden oder einmal im Browser „Passwort vergessen“ nutzen, um für dein Google-Konto ein Passwort zu setzen.</p> : null}
      <div class="divider"><span>oder mit E-Mail</span></div>
      <form class="stack" onSubmit={(event) => { event.preventDefault(); void run(() => signInEmail(email.trim(), password, mode === 'create')); }}>
        <Field label="E-Mail"><input type="email" autoComplete="email" inputMode="email" value={email} onInput={(event) => setEmail((event.target as HTMLInputElement).value)} required /></Field>
        <Field label="Passwort"><input type="password" autoComplete={mode === 'create' ? 'new-password' : 'current-password'} value={password} onInput={(event) => setPassword((event.target as HTMLInputElement).value)} required minLength={6} /></Field>
        {error ? <p class="run-note error">{error}</p> : null}{info ? <p class="run-note">{info}</p> : null}
        <Button type="submit" variant={standalone ? 'primary' : 'secondary'} loading={busy}>{mode === 'create' ? 'Konto erstellen' : 'Anmelden'}</Button>
        <div class="row-between small"><button type="button" class="link" onClick={() => setMode(mode === 'login' ? 'create' : 'login')}>{mode === 'login' ? 'Neues Konto erstellen' : 'Ich habe schon ein Konto'}</button><button type="button" class="link" onClick={() => { if (!email) { setError('Bitte zuerst die E-Mail eingeben.'); return; } void resetPassword(email).then(() => setInfo('E-Mail zum Zurücksetzen wurde gesendet.'), (err) => setError(authErrorMessage(err))); }}>Passwort vergessen</button></div>
      </form>
      <p class="muted small">Hinweis: E-Mail/Passwort muss im Firebase-Projekt unter Authentication → Sign-in method aktiviert sein.</p>
    </Sheet>
  );
}

function Sidebar({ onNavigate, onSearch, onLogin, onVault, rail = false, onToggleRail }: { onNavigate: () => void; onSearch: () => void; onLogin: () => void; onVault: () => void; rail?: boolean; onToggleRail?: () => void }) {
  const current = route.value;
  const active = runs.value.filter((run) => run.status === 'running').length;
  const waiting = runs.value.filter((run) => run.status === 'waiting' && run.pendingApproval).length;
  const [query, setQuery] = useState('');
  const list = chats.value.filter((chat) => !chat.archived && String(chat.title ?? '').toLowerCase().includes(query.toLowerCase()));
  const go = (page: string, id?: string) => { navigate(page, id); onNavigate(); };
  const { ask, dialog } = useConfirm();
  const removeChat = async (chat: Chat) => {
    const running = runs.value.some((run) => run.chatId === chat.id && ['running', 'ready', 'waiting'].includes(run.status));
    const ok = await ask('Chat löschen?', `„${chat.title}“ und alle Nachrichten werden endgültig gelöscht.${running ? ' Ein laufender Agentenauftrag arbeitet weiter; sein Ergebnis bleibt unter „Aufträge“.' : ' Agentenaufträge bleiben unter „Aufträge“ erhalten.'} Projekte sind nicht betroffen.`, 'Endgültig löschen', true);
    if (!ok) return;
    try {
      const { messages } = await deleteChat(chat.id);
      toast(`Chat gelöscht (${messages} Nachricht${messages === 1 ? '' : 'en'}).`, 'success');
      if (current.page === 'chat' && current.id === chat.id) navigate('chat');
    } catch (error) { toast(`Löschen fehlgeschlagen: ${errorMessage(error)}`, 'error'); }
  };
  return (
    <nav class={`sidebar ${rail ? 'rail' : ''}`} aria-label="Hauptnavigation">
      {dialog}
      <div class="side-head">
        {rail ? <button type="button" class="brand-mark as-btn" aria-label="Seitenleiste einblenden" title="Seitenleiste einblenden" onClick={onToggleRail}><Icon name="logo" size={18} /></button>
          : <button type="button" class="brand" onClick={() => go('chat')} aria-label="Agentix – neuer Chat"><span class="brand-mark"><Icon name="logo" size={18} /></span><span class="brand-name">Agentix</span></button>}
        {onToggleRail && !rail ? <button type="button" class="icon-btn side-toggle" aria-label="Seitenleiste ausblenden" title="Seitenleiste ausblenden" onClick={onToggleRail}><Icon name="sidebar" size={18} /></button> : null}
      </div>
      <div class="nav-list">
        <button type="button" class={`nav-item nav-new ${current.page === 'chat' && !current.id ? 'active' : ''}`} onClick={() => go('chat')} title="Neuer Chat"><Icon name="compose" size={18} /><span>Neuer Chat</span></button>
        <button type="button" class="nav-item" onClick={() => { onSearch(); onNavigate(); }} title="Suchen (⌘K)"><Icon name="search" size={18} /><span>Suchen</span><kbd>⌘K</kbd></button>
        <div class="nav-gap" />
        {PRIMARY.map((entry) => {
          const on = entry.match.includes(current.page);
          return (
            <button type="button" key={entry.page} class={`nav-item ${on ? 'active' : ''}`} onClick={() => go(entry.page)} aria-current={on ? 'page' : undefined} title={entry.label}>
              <Icon name={entry.icon} size={18} /><span>{entry.label}</span>
              {entry.page === 'tasks' && waiting ? <small class="badge warn" title="Wartet auf Freigabe">{waiting}</small> : entry.page === 'tasks' && active ? <small class="badge live" title="Laufende Aufträge">{active}</small> : null}
            </button>
          );
        })}
      </div>
      {!rail ? (
        <div class="side-section">
          {chats.value.length > 12 ? <input class="side-search" type="search" placeholder="Chats filtern" value={query} onInput={(event) => setQuery((event.target as HTMLInputElement).value)} aria-label="Gespräche durchsuchen" /> : null}
          <div class="chat-list">
            {list.length ? groupChats(list).map(([label, items]) => (
              <div class="chat-group" key={label}>
                <div class="side-title">{label}</div>
                {items.map((chat) => <ChatItem key={chat.id} chat={chat} active={current.page === 'chat' && current.id === chat.id} onOpen={() => go('chat', chat.id)} onDelete={(item) => void removeChat(item)} />)}
              </div>
            )) : <p class="muted small pad">{query ? 'Keine Treffer.' : 'Deine Chats erscheinen hier.'}</p>}
            {chats.value.length >= chatLimit.value && !query ? <button type="button" class="link small pad" onClick={loadMoreChats}>Ältere Chats laden</button> : null}
          </div>
        </div>
      ) : <div class="side-spacer" />}
      <div class="sidebar-foot">
        <AccountMenu onNavigate={onNavigate} onLogin={onLogin} onVault={onVault} compact={rail} />
      </div>
    </nav>
  );
}

const TITLES: Record<string, string> = { integrations: 'Integrationen', chat: 'Neuer Chat', projects: 'Projekte', agents: 'Agenten', tasks: 'Agenten', hub: 'Modelle', tools: 'Werkzeuge', files: 'Dateien', resources: 'Ressourcen', automations: 'Automatisierungen', settings: 'Einstellungen', setup: 'Einrichtung', welcome: 'Willkommen' };

export function App() {
  const [drawer, setDrawer] = useState(false);
  const [auth, setAuth] = useState(false);
  const [vault, setVault] = useState(false);
  const [palette, setPalette] = useState(false);
  const [booted, setBooted] = useState(false);
  const [rail, setRail] = useState(() => readFlag(RAIL_KEY));
  const [scrolled, setScrolled] = useState(false);
  const toggleRail = () => setRail((value) => { writeFlag(RAIL_KEY, !value); return !value; });
  // Rückkehr vom Google-Login (Homescreen-App, Weiterleitung)
  useEffect(() => { void completeGoogleRedirect().then((error) => { if (location.hash === '#/chat') navigate('chat'); if (error === 'redirect_uri_mismatch') { googleSetupHint.value = true; setAuth(true); } else if (error) toast(error, 'error'); }, (error) => toast(authErrorMessage(error), 'error')); }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === 'k') { event.preventDefault(); setPalette((value) => !value); }
      if (event.key === '\\') { event.preventDefault(); toggleRail(); }
      if (event.shiftKey && event.key.toLowerCase() === 'o') { event.preventDefault(); navigate('chat'); }
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Rückkehr von einer OAuth-Anmeldung (Integrationen) verarbeiten, sobald die Integrationen geladen sind.
  useEffect(() => { if (cloud.value && secrets.value && new URLSearchParams(location.search).has('code')) void import('./services/integrations').then((module) => module.completeOAuthRedirect()); }, [cloud.value, secrets.value, integrations.value.length > 0]);
  const desktop = useMedia('(min-width: 900px)');
  const current = route.value;
  // Erster Start auf diesem Gerät ohne Konto und ohne Chats: Einführung zeigen.
  useEffect(() => { if (user.value === null && !chats.value.length && (current.page === 'chat' && !current.id)) void import('./views/welcome').then((module) => { if (module.needsOnboarding()) navigate('welcome'); }); }, [user.value === null]);
  const chat = current.page === 'chat' && current.id ? chats.value.find((item) => item.id === current.id) : null;
  useEffect(() => { if (cloud.value && secrets.value && runs.value.length) void resumeStalledRuns(); }, [cloud.value, secrets.value, runs.value.length]);
  useEffect(() => { document.title = chat ? `${chat.title} · Agentix` : `${TITLES[current.page] ?? 'Agentix'} · Agentix`; }, [current.page, chat?.title]);
  useEffect(() => { document.body.classList.toggle('drawer-open', drawer && !desktop); }, [drawer, desktop]);
  useEffect(() => { setScrolled(false); }, [current.page, current.id]);
  const inSettings = SETTINGS_PAGES.includes(current.page);
  const section: SettingsSection | null = inSettings ? (current.page === 'settings' ? ((current.id as SettingsSection | null) ?? (desktop ? 'general' : null)) : SECTION_BY_PAGE[current.page]) : null;
  const page = (() => {
    switch (current.page) {
      case 'projects': return <ProjectsView />;
      case 'agents': return <AgentsView />;
      case 'tasks': return <TasksView runId={current.id} />;
      case 'hub': return <HubView />;
      case 'integrations': return <IntegrationsView />;
      case 'tools': return <ToolsView />;
      case 'files': return <FilesView />;
      case 'resources': return <ResourcesView />;
      case 'automations': return <AutomationsView />;
      case 'settings': return section === 'extensions' ? <ExtensionsView /> : section ? <SettingsView onLogin={() => setAuth(true)} section={section} /> : <SettingsHome />;
      case 'setup': return <SetupView onLogin={() => setAuth(true)} />;
      case 'welcome': return <WelcomeView onLogin={() => setAuth(true)} />;
      default: return <ChatView chatId={current.id} />;
    }
  })();
  const ready = db.value !== null && user.value !== undefined;
  // Gleiche Baumstruktur vor und nach dem Laden, damit die Startanimation nicht neu beginnt.
  const boot = booted ? null : <BootScreen ready={ready} onDone={() => setBooted(true)} />;
  if (!ready) return <>{boot}{null}</>;
  const sectionTitle = inSettings && section ? { general: 'Allgemein', personal: 'Personalisierung', security: 'Sicherheit', limits: 'Kosten & Limits', workers: 'Worker', extensions: 'Erweiterungen' }[section as string] : null;
  const title = chat?.title ?? sectionTitle ?? TITLES[current.page] ?? 'Agentix';
  // Großer Seitentitel im Inhalt; in der Kopfzeile erscheint er erst beim Scrollen (wie in iOS). Chats zeigen ihren Titel immer.
  const showTitle = Boolean(chat) || scrolled || (!desktop && current.page === 'chat');
  const locked = Boolean(vaultBlob.value || cloud.value) && !secrets.value;
  return (
    <>{boot}
    <div class={`shell ${desktop ? 'desktop' : 'mobile'} ${desktop && rail ? 'with-rail' : ''}`}>
      {desktop ? <Sidebar onNavigate={() => undefined} onSearch={() => setPalette(true)} onLogin={() => setAuth(true)} onVault={() => setVault(true)} rail={rail} onToggleRail={toggleRail} /> : (
        <>
          <div class={`drawer ${drawer ? 'open' : ''}`} aria-hidden={!drawer} inert={!drawer}><Sidebar onNavigate={() => setDrawer(false)} onSearch={() => setPalette(true)} onLogin={() => setAuth(true)} onVault={() => setVault(true)} /></div>
          <div class={`scrim ${drawer ? 'show' : ''}`} onClick={() => setDrawer(false)} aria-hidden="true" />
        </>
      )}
      <main class="main">
        <header class={`topbar ${scrolled ? 'scrolled' : ''}`}>
          {!desktop ? <button type="button" class="icon-btn" aria-label="Navigation öffnen" onClick={() => setDrawer(true)}><Icon name="menu" size={20} /></button> : null}
          <div class={`topbar-title ${showTitle ? 'show' : ''}`}><strong class="clamp1">{current.page === 'chat' && !chat && !desktop ? 'Agentix' : title}</strong></div>
          <div class="topbar-actions">
            {!online.value ? <span class="pill pill-amber"><i class="pill-dot" />Offline</span> : null}
            {locked ? <button type="button" class="icon-btn locked" aria-label="Tresor entsperren" title="Tresor gesperrt – entsperren" onClick={() => setVault(true)}><Icon name="lock" size={18} /></button> : null}
            <button type="button" class="icon-btn" aria-label="Suchen und Befehle (⌘K)" title="Suchen und Befehle (⌘K)" onClick={() => setPalette(true)}><Icon name="search" size={18} /></button>
            {!user.value && firebaseConfigured() ? <Button size="sm" variant="primary" onClick={() => setAuth(true)}>Anmelden</Button> : null}
            {!desktop || rail ? <button type="button" class="icon-btn" aria-label="Neuer Chat" title="Neuer Chat (⇧⌘O)" onClick={() => navigate('chat')}><Icon name="compose" size={18} /></button> : null}
          </div>
        </header>
        {dataError.value ? <div class="banner error"><Icon name="alert" size={15} /> Datenbankfehler: {dataError.value}{/permission/i.test(dataError.value) ? ' – Firestore-Regeln veröffentlichen (Einrichtung → Datenbank).' : ''}</div> : null}
        <div class="page" onScrollCapture={(event) => { const target = event.target as HTMLElement; if (target.classList?.contains('content') || target.classList?.contains('welcome-flow')) setScrolled(target.scrollTop > 44); }}>
          <Suspense fallback={<div class="content"><div class="page-skeleton"><i /><i /><i /></div></div>}>{inSettings ? <SettingsShell section={section}>{page}</SettingsShell> : page}</Suspense>
        </div>
      </main>
      <div class="toasts" role="status" aria-live="polite">{toasts.value.slice(-2).map((item) => <ToastView key={item.id} item={item} />)}</div>
      <AuthSheet open={auth} onClose={() => setAuth(false)} />
      {palette ? <Suspense fallback={null}><CommandPalette open={palette} onClose={() => setPalette(false)} onVault={() => setVault(true)} /></Suspense> : null}
      <Sheet open={vault} title="Schlüsseltresor" onClose={() => setVault(false)}><VaultUnlock onDone={() => setVault(false)} /></Sheet>
    </div>
    </>
  );
}

export { signOutUser };
