import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { navigate, relTime, route, useMedia } from './hooks';
import { authErrorMessage, completeGoogleRedirect, firebaseConfigured, googleRedirectUri, resetPassword, signInEmail, signInGoogle, signInGoogleRedirect, signOutUser } from './services/firebase';
import { resumeStalledRuns } from './services/runs';
import { chats, cloud, dataError, db, integrations, online, runs, secrets, toast, toasts, user, vaultBlob } from './state';
import { Icon } from './ui/icons';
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
const IntegrationsView = lazy(() => import('./views/integrations').then((module) => module.IntegrationsView));

const NAV = [
  { page: 'chat', label: 'Chat', icon: 'chat' },
  { page: 'projects', label: 'Projekte', icon: 'folder' },
  { page: 'agents', label: 'Agenten', icon: 'agent' },
  { page: 'tasks', label: 'Aufgaben', icon: 'tasks' },
  { page: 'hub', label: 'Model Hub', icon: 'cube' },
  { page: 'integrations', label: 'Integrationen', icon: 'link' },
  { page: 'tools', label: 'Tools', icon: 'tool' },
  { page: 'files', label: 'Dateien', icon: 'file' },
  { page: 'resources', label: 'Ressourcen', icon: 'gauge' },
  { page: 'automations', label: 'Automatisierungen', icon: 'repeat' },
  { page: 'settings', label: 'Einstellungen', icon: 'settings' },
];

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

function Sidebar({ onNavigate }: { onNavigate: () => void }) {
  const current = route.value;
  const active = runs.value.filter((run) => run.status === 'running').length;
  const waiting = runs.value.filter((run) => run.status === 'waiting' && run.pendingApproval).length;
  const [query, setQuery] = useState('');
  const list = chats.value.filter((chat) => !chat.archived && chat.title.toLowerCase().includes(query.toLowerCase())).slice(0, 60);
  const go = (page: string, id?: string) => { navigate(page, id); onNavigate(); };
  return (
    <nav class="sidebar" aria-label="Hauptnavigation">
      <div class="brand"><span class="brand-mark"><Icon name="sparkle" size={18} /></span><span class="brand-name">Agentix</span></div>
      <button type="button" class="new-chat" onClick={() => go('chat')}><Icon name="plus" size={17} /> Neues Gespräch</button>
      <div class="nav-list">
        {NAV.slice(0, 10).map((item) => (
          <button type="button" key={item.page} class={`nav-item ${current.page === item.page && !(item.page === 'chat' && current.id) ? 'active' : ''}`} onClick={() => go(item.page)} aria-current={current.page === item.page ? 'page' : undefined}>
            <Icon name={item.icon} size={18} /><span>{item.label}</span>
            {item.page === 'agents' && active ? <small class="badge live">{active}</small> : null}
            {item.page === 'tasks' && waiting ? <small class="badge warn">{waiting}</small> : null}
          </button>
        ))}
      </div>
      <div class="side-section">
        <div class="side-title">Gespräche</div>
        {chats.value.length > 8 ? <input class="side-search" type="search" placeholder="Suchen" value={query} onInput={(event) => setQuery((event.target as HTMLInputElement).value)} aria-label="Gespräche durchsuchen" /> : null}
        <div class="chat-list">
          {list.length ? list.map((chat) => {
            const live = runs.value.some((run) => run.chatId === chat.id && run.status === 'running');
            return <button type="button" key={chat.id} class={`chat-item ${current.page === 'chat' && current.id === chat.id ? 'active' : ''}`} onClick={() => go('chat', chat.id)}>{live ? <span class="run-orb running" aria-label="Agent arbeitet" /> : null}<span class="clamp1">{chat.title}</span><time>{relTime(chat.lastMessageAt)}</time></button>;
          }) : <p class="muted small pad">Noch keine Gespräche.</p>}
        </div>
      </div>
      <div class="sidebar-foot">
        <button type="button" class={`nav-item ${current.page === 'settings' ? 'active' : ''}`} onClick={() => go('settings')}><Icon name="settings" size={18} /><span>Einstellungen</span></button>
      </div>
    </nav>
  );
}

const TITLES: Record<string, string> = { integrations: 'Integrationen', chat: 'Chat', projects: 'Projekte', agents: 'Agenten', tasks: 'Aufgaben', hub: 'Model Hub', tools: 'Tools', files: 'Dateien', resources: 'Ressourcen', automations: 'Automatisierungen', settings: 'Einstellungen', setup: 'Einrichtung' };

export function App() {
  const [drawer, setDrawer] = useState(false);
  const [auth, setAuth] = useState(false);
  const [vault, setVault] = useState(false);
  const [palette, setPalette] = useState(false);
  // Rückkehr vom Google-Login (Homescreen-App, Weiterleitung)
  useEffect(() => { void completeGoogleRedirect().then((error) => { if (location.hash === '#/chat') navigate('chat'); if (error === 'redirect_uri_mismatch') { googleSetupHint.value = true; setAuth(true); } else if (error) toast(error, 'error'); }, (error) => toast(authErrorMessage(error), 'error')); }, []);
  useEffect(() => { const onKey = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setPalette((value) => !value); } }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, []);
  // Rückkehr von einer OAuth-Anmeldung (Integrationen) verarbeiten, sobald die Integrationen geladen sind.
  useEffect(() => { if (cloud.value && secrets.value && new URLSearchParams(location.search).has('code')) void import('./services/integrations').then((module) => module.completeOAuthRedirect()); }, [cloud.value, secrets.value, integrations.value.length > 0]);
  const desktop = useMedia('(min-width: 900px)');
  const current = route.value;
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
      default: return <ChatView chatId={current.id} />;
    }
  })();
  if (db.value === null || user.value === undefined) return <div class="boot"><span class="brand-mark big"><Icon name="sparkle" size={26} /></span></div>;
  return (
    <div class={`shell ${desktop ? 'desktop' : 'mobile'}`}>
      {desktop ? <Sidebar onNavigate={() => undefined} /> : (
        <>
          <div class={`drawer ${drawer ? 'open' : ''}`} aria-hidden={!drawer}><Sidebar onNavigate={() => setDrawer(false)} /></div>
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
  );
}

export { signOutUser };
