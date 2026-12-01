import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { navigate, relTime, route, useMedia } from './hooks';
import { authErrorMessage, completeGoogleRedirect, firebaseConfigured, googleRedirectUri, resetPassword, signInEmail, signInGoogle, signInGoogleRedirect, signOutUser } from './services/firebase';
import { resumeStalledRuns } from './services/runs';
import { chatLimit, loadMoreChats, chats, cloud, dataError, db, integrations, online, runs, secrets, toast, toasts, user, vaultBlob } from './state';
import { Icon } from './ui/icons';
import { BootScreen } from './ui/boot';
import { Button, Field, Sheet } from './ui/primitives';
import { ChatView } from './views/chat';
import { lazy, Suspense } from 'preact/compat';
import { SettingsView, VaultUnlock } from './views/settings';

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

// Hauptnavigation bewusst kurz: was man täglich braucht oben, Ausstattung und System in der „Werkstatt“.
const PRIMARY = [
  { page: 'tasks', label: 'Aufträge', icon: 'tasks' },
  { page: 'projects', label: 'Projekte', icon: 'folder' },
  { page: 'files', label: 'Dateien', icon: 'file' },
];
const WORKSHOP = [
  { page: 'hub', label: 'Modelle', icon: 'brain' },
  { page: 'integrations', label: 'Integrationen', icon: 'blocks' },
  { page: 'tools', label: 'Tools', icon: 'tool' },
  { page: 'automations', label: 'Automatisierungen', icon: 'repeat' },
  { page: 'agents', label: 'Agenten', icon: 'agent' },
  { page: 'resources', label: 'Ressourcen', icon: 'gauge' },
];
const WORKSHOP_KEY = 'agentix-workshop-open';
function readFlag(key: string) { try { return localStorage.getItem(key) === '1'; } catch { return false; } }
function writeFlag(key: string, value: boolean) { try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* privat */ } }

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

function Sidebar({ onNavigate, onSearch }: { onNavigate: () => void; onSearch: () => void }) {
  const current = route.value;
  const active = runs.value.filter((run) => run.status === 'running').length;
  const waiting = runs.value.filter((run) => run.status === 'waiting' && run.pendingApproval).length;
  const inWorkshop = WORKSHOP.some((item) => item.page === current.page);
  const [workshop, setWorkshop] = useState(() => readFlag(WORKSHOP_KEY) || inWorkshop);
  useEffect(() => { if (inWorkshop) setWorkshop(true); }, [inWorkshop]);
  const [query, setQuery] = useState('');
  const list = chats.value.filter((chat) => !chat.archived && String(chat.title ?? '').toLowerCase().includes(query.toLowerCase()));
  const go = (page: string, id?: string) => { navigate(page, id); onNavigate(); };
  const item = (entry: { page: string; label: string; icon: string }) => (
    <button type="button" key={entry.page} class={`nav-item ${current.page === entry.page ? 'active' : ''}`} onClick={() => go(entry.page)} aria-current={current.page === entry.page ? 'page' : undefined}>
      <Icon name={entry.icon} size={18} /><span>{entry.label}</span>
      {entry.page === 'tasks' && waiting ? <small class="badge warn" title="Wartet auf Freigabe">{waiting}</small> : entry.page === 'tasks' && active ? <small class="badge live" title="Laufende Aufträge">{active}</small> : null}
    </button>
  );
  return (
    <nav class="sidebar" aria-label="Hauptnavigation">
      <div class="brand"><span class="brand-mark"><Icon name="sparkle" size={18} /></span><span class="brand-name">Agentix</span></div>
      <div class="side-actions">
        <button type="button" class="new-chat" onClick={() => go('chat')}><Icon name="plus" size={17} /> Neuer Chat</button>
        <button type="button" class="icon-btn side-search-btn" aria-label="Suchen (⌘K)" title="Suchen (⌘K)" onClick={() => { onSearch(); onNavigate(); }}><Icon name="search" size={17} /></button>
      </div>
      <div class="nav-list">
        {PRIMARY.map(item)}
        <button type="button" class={`nav-item nav-group ${workshop ? 'open' : ''} ${inWorkshop && !workshop ? 'active' : ''}`} aria-expanded={workshop} onClick={() => { setWorkshop(!workshop); writeFlag(WORKSHOP_KEY, !workshop); }}>
          <Icon name="grid" size={18} /><span>Werkstatt</span><Icon name="chevron" size={14} class="nav-chev" />
        </button>
        <div class={`nav-sub ${workshop ? 'open' : ''}`} inert={!workshop}><div>{WORKSHOP.map(item)}</div></div>
      </div>
      <div class="side-section">
        <div class="side-title">Verlauf</div>
        {chats.value.length > 8 ? <input class="side-search" type="search" placeholder="Chats filtern" value={query} onInput={(event) => setQuery((event.target as HTMLInputElement).value)} aria-label="Gespräche durchsuchen" /> : null}
        <div class="chat-list">
          {list.length ? list.map((chat) => {
            const live = runs.value.some((run) => run.chatId === chat.id && run.status === 'running');
            return <button type="button" key={chat.id} class={`chat-item ${current.page === 'chat' && current.id === chat.id ? 'active' : ''}`} onClick={() => go('chat', chat.id)}>{live ? <span class="run-orb running" aria-label="Agent arbeitet" /> : null}<span class="clamp1">{chat.title}</span><time>{relTime(chat.lastMessageAt)}</time></button>;
          }) : <p class="muted small pad">Noch keine Chats.</p>}
          {chats.value.length >= chatLimit.value && !query ? <button type="button" class="link small pad" onClick={loadMoreChats}>Ältere Chats laden</button> : null}
        </div>
      </div>
      <div class="sidebar-foot">
        <button type="button" class={`nav-item ${current.page === 'settings' || current.page === 'setup' ? 'active' : ''}`} onClick={() => go('settings')}><Icon name="settings" size={18} /><span>Einstellungen</span></button>
      </div>
    </nav>
  );
}

const TITLES: Record<string, string> = { integrations: 'Integrationen', chat: 'Chat', projects: 'Projekte', agents: 'Agenten', tasks: 'Aufträge', hub: 'Modelle', tools: 'Tools', files: 'Dateien', resources: 'Ressourcen', automations: 'Automatisierungen', settings: 'Einstellungen', setup: 'Einrichtung', welcome: 'Willkommen' };

export function App() {
  const [drawer, setDrawer] = useState(false);
  const [auth, setAuth] = useState(false);
  const [vault, setVault] = useState(false);
  const [palette, setPalette] = useState(false);
  const [booted, setBooted] = useState(false);
  // Rückkehr vom Google-Login (Homescreen-App, Weiterleitung)
  useEffect(() => { void completeGoogleRedirect().then((error) => { if (location.hash === '#/chat') navigate('chat'); if (error === 'redirect_uri_mismatch') { googleSetupHint.value = true; setAuth(true); } else if (error) toast(error, 'error'); }, (error) => toast(authErrorMessage(error), 'error')); }, []);
  useEffect(() => { const onKey = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setPalette((value) => !value); } }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, []);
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
      case 'settings': return <SettingsView onLogin={() => setAuth(true)} />;
      case 'setup': return <SetupView onLogin={() => setAuth(true)} />;
      case 'welcome': return <WelcomeView onLogin={() => setAuth(true)} />;
      default: return <ChatView chatId={current.id} />;
    }
  })();
  const ready = db.value !== null && user.value !== undefined;
  // Gleiche Baumstruktur vor und nach dem Laden, damit die Startanimation nicht neu beginnt.
  const boot = booted ? null : <BootScreen ready={ready} onDone={() => setBooted(true)} />;
  if (!ready) return <>{boot}{null}</>;
  return (
    <>{boot}
    <div class={`shell ${desktop ? 'desktop' : 'mobile'}`}>
      {desktop ? <Sidebar onNavigate={() => undefined} onSearch={() => setPalette(true)} /> : (
        <>
          <div class={`drawer ${drawer ? 'open' : ''}`} aria-hidden={!drawer}><Sidebar onNavigate={() => setDrawer(false)} onSearch={() => setPalette(true)} /></div>
          <div class={`scrim ${drawer ? 'show' : ''}`} onClick={() => setDrawer(false)} aria-hidden="true" />
        </>
      )}
      <main class="main">
        <header class="topbar">
          {!desktop ? <button type="button" class="icon-btn" aria-label="Navigation öffnen" onClick={() => setDrawer(true)}><Icon name="menu" size={20} /></button> : null}
          <div class="topbar-title"><strong class="clamp1">{chat?.title ?? TITLES[current.page] ?? 'Agentix'}</strong></div>
          <div class="topbar-actions">
            <button type="button" class="icon-btn" aria-label="Suchen und Befehle (⌘K)" title="Suchen und Befehle (⌘K)" onClick={() => setPalette(true)}><Icon name="search" size={18} /></button>
            {!online.value ? <span class="pill pill-amber"><i class="pill-dot" />Offline</span> : null}
            {vaultBlob.value || cloud.value ? <button type="button" class={`icon-btn ${secrets.value ? '' : 'locked'}`} aria-label={secrets.value ? 'Tresor entsperrt' : 'Tresor entsperren'} title={secrets.value ? 'Tresor entsperrt' : 'Tresor gesperrt'} onClick={() => setVault(true)}><Icon name={secrets.value ? 'unlock' : 'lock'} size={18} /></button> : null}
            {user.value ? <button type="button" class="avatar" aria-label="Konto" onClick={() => navigate('settings')}>{user.value.photoURL ? <img src={user.value.photoURL} alt="" /> : (user.value.email ?? '?').slice(0, 1).toUpperCase()}</button>
              : firebaseConfigured() ? <Button size="sm" variant="primary" onClick={() => setAuth(true)}>Anmelden</Button> : null}
          </div>
        </header>
        {dataError.value ? <div class="banner error"><Icon name="alert" size={15} /> Datenbankfehler: {dataError.value}{/permission/i.test(dataError.value) ? ' – Firestore-Regeln veröffentlichen (Einrichtung → Datenbank).' : ''}</div> : null}
        <div class="page"><Suspense fallback={<div class="content"><p class="muted center">Lädt…</p></div>}>{page}</Suspense></div>
      </main>
      <div class="toasts" role="status" aria-live="polite">{toasts.value.map((item) => <div key={item.id} class={`toast toast-${item.tone}`}>{item.text}</div>)}</div>
      <AuthSheet open={auth} onClose={() => setAuth(false)} />
      {palette ? <Suspense fallback={null}><CommandPalette open={palette} onClose={() => setPalette(false)} onVault={() => setVault(true)} /></Suspense> : null}
      <Sheet open={vault} title="Schlüsseltresor" onClose={() => setVault(false)}><VaultUnlock onDone={() => setVault(false)} /></Sheet>
    </div>
    </>
  );
}

export { signOutUser };
