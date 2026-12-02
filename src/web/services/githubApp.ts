/**
 * GitHub App über den Manifest-Ablauf von GitHub: Ein Klick öffnet GitHub mit vorausgefüllter App (minimale Rechte,
 * keine Webhooks). GitHub leitet mit einem einmaligen Code zurück; Agentix tauscht ihn gegen die App-Daten und legt
 * den privaten Schlüssel ausschließlich als verschlüsseltes GitHub-Actions-Secret ab (nicht im Tresor, nicht in
 * Firestore, nicht im Repository). Kurzlebige Installations-Tokens erzeugt nur der Worker (runner/githubApp.ts).
 */
import type { GitHubAppSettings } from '../../core/types';
import { effect, signal } from '@preact/signals';
import { effectiveSettings, saveSettings, secrets } from '../state';
import { addWorkerSecret } from './runs';

export const APP_PERMISSIONS = { contents: 'write', pull_requests: 'write', issues: 'write', metadata: 'read' } as const;
const PENDING = 'agentix.ghAppFlow';

export function appBaseUrl() { return `${location.origin}${import.meta.env.BASE_URL}`; }

export function buildManifest(login: string, baseUrl: string) {
  return {
    name: `Agentix ${login}`.slice(0, 34),
    url: baseUrl,
    hook_attributes: { url: baseUrl, active: false },
    redirect_url: baseUrl,
    setup_url: baseUrl,
    setup_on_update: true,
    public: false,
    default_permissions: APP_PERMISSIONS,
    default_events: [],
    description: 'Agentix-Worker: kurzlebiger Zugriff nur auf freigegebene Repositories (Inhalte, Pull Requests, Issues).',
  };
}

/** Öffnet GitHub mit vorausgefüllter App. Voraussetzung: Worker eingerichtet und Tresor entsperrt. */
export function startAppCreation(login: string) {
  if (!effectiveSettings.value.github?.installedAt) throw new Error('Zuerst den Cloud-Worker einrichten.');
  if (!secrets.value) throw new Error('Tresor entsperren – der Schlüssel der App wird sofort sicher hinterlegt.');
  const state = crypto.getRandomValues(new Uint32Array(4)).join('-');
  try { sessionStorage.setItem(PENDING, JSON.stringify({ state, at: Date.now() })); } catch { /* privat */ }
  const form = document.createElement('form');
  form.method = 'post'; form.action = `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`;
  const input = document.createElement('input'); input.type = 'hidden'; input.name = 'manifest'; input.value = JSON.stringify(buildManifest(login, appBaseUrl()));
  form.appendChild(input); document.body.appendChild(form); form.submit();
}

export type Callback = { kind: 'created'; code: string } | { kind: 'installed'; installationId: number };

/** Rücksprung von GitHub auswerten (Query vor dem #) und Adresse bereinigen. */
export function readCallback(): Callback | null {
  const params = new URLSearchParams(location.search);
  const code = params.get('code'); const state = params.get('state'); const installation = params.get('installation_id');
  let result: Callback | null = null;
  if (code && state) {
    let pending: { state: string } | null = null;
    try { pending = JSON.parse(sessionStorage.getItem(PENDING) ?? 'null'); } catch { /* privat */ }
    if (pending?.state === state) { result = { kind: 'created', code }; try { sessionStorage.setItem(`${PENDING}.code`, code); } catch { /* privat */ } }
  } else if (installation && /^\d+$/.test(installation)) result = { kind: 'installed', installationId: Number(installation) };
  if (params.has('code') || params.has('installation_id')) history.replaceState(null, '', `${location.pathname}${location.hash}`);
  return result;
}

/** Rücksprung von GitHub beim App-Start (main.tsx), damit die Erweiterungen-Seite ihn verarbeiten kann. */
export const githubCallback = signal<Callback | null>(null);

export function pendingCode(): string | null { try { return sessionStorage.getItem(`${PENDING}.code`); } catch { return null; } }

/** Einmaliger Code → App-Daten. Erst wenn der Schlüssel sicher hinterlegt werden kann (Tresor offen). */
export async function finishAppCreation(code: string, fetcher: typeof fetch = fetch): Promise<GitHubAppSettings> {
  if (!secrets.value) throw new Error('Tresor entsperren, um die App-Einrichtung abzuschließen (der Code ist ca. 1 h gültig).');
  const response = await fetcher(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST', headers: { Accept: 'application/vnd.github+json' } });
  if (!response.ok) throw new Error(response.status === 404 ? 'Der Code ist abgelaufen oder wurde schon verwendet. Bitte die App bei GitHub löschen und neu anlegen.' : `GitHub hat den Code abgelehnt (HTTP ${response.status}).`);
  const data = await response.json() as { id: number; slug: string; name: string; owner: { login: string }; html_url: string; pem: string };
  // Nur ID und Schlüssel werden gebraucht; client_secret/webhook_secret werden verworfen.
  await addWorkerSecret('AGENTIX_GH_APP_ID', String(data.id));
  await addWorkerSecret('AGENTIX_GH_APP_KEY', data.pem);
  const app: GitHubAppSettings = { appId: data.id, slug: data.slug, name: data.name, owner: data.owner.login, htmlUrl: data.html_url, createdAt: new Date().toISOString(), keyStoredAt: new Date().toISOString(), installationId: null, installedAt: null };
  await saveSettings({ githubApp: app });
  try { sessionStorage.removeItem(`${PENDING}.code`); sessionStorage.removeItem(PENDING); } catch { /* privat */ }
  return app;
}

export async function recordInstallation(installationId: number) {
  const app = effectiveSettings.value.githubApp;
  if (!app) return;
  await saveSettings({ githubApp: { ...app, installationId, installedAt: new Date().toISOString() } });
}

/** Installation festhalten, sobald die Einstellungen (mit der App) geladen sind – unabhängig von der geöffneten Seite. */
export function recordWhenReady(installationId: number) {
  const stop = effect(() => {
    const app = effectiveSettings.value.githubApp;
    if (!app) return;
    queueMicrotask(() => stop());
    if (app.installationId !== installationId || !app.installedAt) void recordInstallation(installationId);
  });
  setTimeout(() => stop(), 60_000);
}

export const installUrl = (app: GitHubAppSettings) => `https://github.com/apps/${app.slug}/installations/new`;
