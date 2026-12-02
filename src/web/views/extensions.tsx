import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { DESKTOP_ENVIRONMENTS } from '../../core/desktop';
import { relTime, navigate, useDoc } from '../hooks';
import { finishAppCreation, installUrl, pendingCode, startAppCreation, APP_PERMISSIONS } from '../services/githubApp';
import { firebaseConfig } from '../services/firebase';
import { disablePush, enablePush, pushStatus, saveVapidKey, sendTestPush, thisDeviceRegistered, uploadServiceAccount } from '../services/push';
import { dispatchWorkerTask, githubClient } from '../services/runs';
import { cloud, db, effectiveSettings, models, projects, secrets, toast, workers } from '../state';
import { CATEGORIES, categoryEnabled, type NotificationRecord, type NotifyCategory, type NotifyPrefs } from '../../core/notifications';
import { errorMessage } from '../../core/util';
import { Icon } from '../ui/icons';
import { Button, Card, Field, PageHeader, Pill, Toggle } from '../ui/primitives';
import { VaultUnlock } from './settings';

type StepState = 'done' | 'todo' | 'blocked' | 'info';
function Step({ state, title, children, action }: { state: StepState; title: string; children?: ComponentChildren; action?: ComponentChildren }) {
  return (
    <li class={`ext-step s-${state}`}>
      <span class="ext-step-mark" aria-label={state === 'done' ? 'erledigt' : state === 'blocked' ? 'nicht verfügbar' : 'offen'}><Icon name={state === 'done' ? 'check' : state === 'blocked' ? 'close' : state === 'info' ? 'info' : 'clock'} size={13} /></span>
      <div class="ext-step-body"><strong>{title}</strong>{children ? <div class="ext-step-text">{children}</div> : null}{action ? <div class="ext-step-action">{action}</div> : null}</div>
    </li>
  );
}
const ext = (href: string, label: string) => <a class="link" href={href} target="_blank" rel="noopener noreferrer">{label} <Icon name="external" size={12} /></a>;
const busyRun = async (set: (value: boolean) => void, fn: () => Promise<unknown>, ok?: string) => { set(true); try { await fn(); if (ok) toast(ok, 'success'); } catch (error) { toast(error instanceof Error ? error.message : String(error), 'error'); } finally { set(false); } };

// ───────────── Web-Push ─────────────
function PushCard() {
  const settings = effectiveSettings.value;
  const status = pushStatus();
  const doc = useDoc<{ tokens?: Record<string, unknown>; prefs?: Record<string, boolean>; lastTest?: { at: string; sent: number; note: string | null } }>(cloud.value ? 'meta/push' : null);
  const [vapid, setVapid] = useState('');
  const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState(thisDeviceRegistered());
  const devices = Object.values(doc?.tokens ?? {}).filter(Boolean).length;
  const project = firebaseConfig.projectId || '<projekt>';
  const ready = status.supported && Boolean(settings.push?.vapidKey && settings.push?.serviceAccount && registered);
  return (
    <Card title={<span class="row-gap"><Icon name="bell" size={16} />Web-Push</span>} actions={<Pill tone={ready ? 'green' : 'amber'} dot>{ready ? 'eingerichtet' : 'Einrichtung offen'}</Pill>}>
      <p class="small muted">Benachrichtigungen auch bei geschlossener App: Auftrag fertig, Freigabe nötig, Fehler, Pause. Versand durch deinen Cloud-Worker über Firebase Cloud Messaging – kostenlos, kein Server, keine Kreditkarte.</p>
      <ol class="ext-steps">
        <Step state={settings.github?.installedAt ? 'done' : 'todo'} title="Cloud-Worker eingerichtet" action={settings.github?.installedAt ? null : <Button size="sm" onClick={() => navigate('setup')}>Einrichtung öffnen</Button>}>Der Worker sendet die Nachrichten.</Step>
        <Step state={settings.push?.vapidKey ? 'done' : 'todo'} title="Öffentlichen Web-Push-Schlüssel (VAPID) eintragen"
          action={<div class="ext-inline"><input class="input" value={vapid} placeholder={settings.push?.vapidKey ? 'gespeichert – zum Ändern neu einfügen' : 'Schlüssel einfügen'} aria-label="VAPID-Schlüssel" onInput={(event) => setVapid((event.target as HTMLInputElement).value)} /><Button size="sm" disabled={!vapid.trim() || busy} onClick={() => busyRun(setBusy, () => saveVapidKey(vapid).then(() => setVapid('')), 'Schlüssel gespeichert.')}>Speichern</Button></div>}>
          {ext(`https://console.firebase.google.com/project/${project}/settings/cloudmessaging`, 'Firebase → Cloud Messaging')} → „Web-Push-Zertifikate“ → „Schlüsselpaar generieren“ → Schlüssel kopieren. Er ist öffentlich (kein Geheimnis).
        </Step>
        <Step state={settings.push?.serviceAccount ? 'done' : 'todo'} title="Versandberechtigung für den Worker (Service-Account)"
          action={<label class={`btn btn-secondary btn-sm ${!secrets.value || !settings.github?.installedAt ? 'disabled' : ''}`}><Icon name="upload" size={14} /><span>{settings.push?.serviceAccount ? 'Neue Datei hochladen' : 'JSON-Datei auswählen'}</span><input type="file" accept="application/json,.json" hidden disabled={!secrets.value || !settings.github?.installedAt} onChange={(event) => { const file = (event.target as HTMLInputElement).files?.[0]; if (file) void busyRun(setBusy, async () => uploadServiceAccount(await file.text()), 'Versandberechtigung sicher beim Worker hinterlegt.'); (event.target as HTMLInputElement).value = ''; }} /></label>}>
          <ol class="ext-sub">
            <li>{ext(`https://console.cloud.google.com/apis/library/fcm.googleapis.com?project=${project}`, '„Firebase Cloud Messaging API“')} aktivieren (meist schon aktiv).</li>
            <li>{ext(`https://console.cloud.google.com/iam-admin/serviceaccounts/create?project=${project}`, 'Service-Account anlegen')}, Name z. B. „agentix-push“, Rolle <strong>„Firebase Cloud Messaging API Admin“</strong> (nur Versand – sicherer als der allgemeine Admin-Schlüssel).</li>
            <li>Beim Service-Account → „Schlüssel“ → „Schlüssel hinzufügen“ → JSON → Datei hier auswählen.</li>
          </ol>
          Die Datei wird nur verschlüsselt als GitHub-Actions-Secret abgelegt – nicht im Tresor, nicht in Firestore, nicht im Repository.{settings.push?.serviceAccount ? <> Hinterlegt: <code>{settings.push.serviceAccount.clientEmail}</code> ({relTime(settings.push.serviceAccount.uploadedAt)}).</> : null}{!secrets.value ? <> <strong>Tresor entsperren</strong>, um hochzuladen.</> : null}
        </Step>
        <Step state={!status.supported ? 'blocked' : registered ? 'done' : 'todo'} title="Dieses Gerät anmelden"
          action={status.supported ? (registered ? <Button size="sm" variant="ghost" loading={busy} onClick={() => busyRun(setBusy, async () => { await disablePush(); setRegistered(false); }, 'Gerät abgemeldet.')}>Abmelden</Button> : <Button size="sm" variant="primary" loading={busy} disabled={!settings.push?.vapidKey} onClick={() => busyRun(setBusy, async () => { await enablePush(); setRegistered(true); }, 'Gerät für Benachrichtigungen angemeldet.')}>Benachrichtigungen erlauben</Button>) : null}>
          {status.reason ?? `Berechtigung: ${status.permission === 'granted' ? 'erlaubt' : status.permission === 'denied' ? 'abgelehnt (in den Browser-Einstellungen änderbar)' : 'noch nicht gefragt'} · Angemeldete Geräte: ${devices}`}
          {status.ios && !status.standalone ? <><br />iPhone: Agentix zuerst über Teilen → „Zum Home-Bildschirm“ installieren und von dort öffnen (iOS 16.4+).</> : null}
        </Step>
        <Step state={doc?.lastTest?.sent ? 'done' : 'todo'} title="Ende-zu-Ende-Test"
          action={<Button size="sm" loading={busy} disabled={!ready} onClick={() => busyRun(setBusy, sendTestPush, 'Worker gestartet – die Testnachricht kommt in ca. 30–60 s.')}>Testnachricht senden</Button>}>
          {doc?.lastTest ? `Letzter Test ${relTime(doc.lastTest.at)}: ${doc.lastTest.sent} gesendet${doc.lastTest.note ? ` – ${doc.lastTest.note}` : ''}.` : 'Startet einen Worker, der eine Testnachricht an alle angemeldeten Geräte sendet.'}
        </Step>
      </ol>
    </Card>
  );
}

// ───────────── GitHub App ─────────────
function GitHubAppCard() {
  const settings = effectiveSettings.value;
  const app = settings.githubApp;
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState(pendingCode());
  useEffect(() => { if (code && secrets.value && !app) void busyRun(setBusy, async () => { await finishAppCreation(code); setCode(null); }, 'GitHub App erstellt – Schlüssel sicher beim Worker hinterlegt.'); }, [code, secrets.value]);
  const create = () => busyRun(setBusy, async () => { const client = githubClient(); if (!client) throw new Error('Tresor entsperren.'); const user = await client.user(); startAppCreation(user.login); });
  const ready = Boolean(app?.keyStoredAt && app.installedAt);
  return (
    <Card title={<span class="row-gap"><Icon name="git" size={16} />GitHub App</span>} actions={<Pill tone={ready ? 'green' : 'amber'} dot>{ready ? 'aktiv' : app ? 'Installation offen' : 'nicht eingerichtet'}</Pill>}>
      <p class="small muted">Statt deinen persönlichen Token an den Worker zu geben, erhält er je Auftrag ein Token, das nur 1 Stunde gilt und nur für das gewählte Repository. Rechte: {Object.entries(APP_PERMISSIONS).map(([key, value]) => `${key} (${value === 'write' ? 'schreiben' : 'lesen'})`).join(', ')}. Keine Webhooks, kein Server.</p>
      <ol class="ext-steps">
        <Step state={settings.github?.installedAt && secrets.value ? 'done' : 'todo'} title="Worker eingerichtet und Tresor entsperrt">Der private Schlüssel der App wird direkt nach dem Erstellen verschlüsselt beim Worker hinterlegt.</Step>
        <Step state={app ? 'done' : code ? 'todo' : 'todo'} title="App bei GitHub erstellen (1 Klick + bestätigen)"
          action={app ? <a class="btn btn-ghost btn-sm" href={app.htmlUrl} target="_blank" rel="noopener noreferrer">{app.name} <Icon name="external" size={12} /></a> : code ? <Button size="sm" variant="primary" loading={busy} disabled={!secrets.value} onClick={() => busyRun(setBusy, async () => { await finishAppCreation(code); setCode(null); }, 'GitHub App erstellt.')}>Einrichtung abschließen</Button> : <Button size="sm" variant="primary" loading={busy} disabled={!secrets.value || !settings.github?.installedAt} onClick={create}>Bei GitHub erstellen</Button>}>
          {app ? `Erstellt ${relTime(app.createdAt)} · App-ID ${app.appId} · Schlüssel als Actions-Secret hinterlegt.` : code ? 'GitHub hat die App erstellt. Tresor entsperren, dann abschließen (Code ca. 1 h gültig).' : 'GitHub öffnet sich mit allen Angaben vorausgefüllt. Dort nur „Create GitHub App“ klicken – du landest automatisch wieder hier.'}
        </Step>
        {code && !app && !secrets.value ? <div class="ext-unlock"><VaultUnlock /></div> : null}
        <Step state={app?.installedAt ? 'done' : 'todo'} title="Repositories freigeben"
          action={app ? <a class="btn btn-secondary btn-sm" href={installUrl(app)} target="_blank" rel="noopener noreferrer">{app.installedAt ? 'Auswahl ändern' : 'Bei GitHub installieren'} <Icon name="external" size={12} /></a> : null}>
          Wähle „Only select repositories“ und die Repositories, mit denen Agenten arbeiten dürfen.{app?.installedAt ? ` Installiert ${relTime(app.installedAt)}.` : ''}
        </Step>
        <Step state="info" title="Was dein persönlicher Token weiter tut">Nur noch Worker-Verwaltung im Worker-Repository (Worker starten, Secrets hinterlegen). Für fremde Repositories wird er nicht mehr an den Worker gegeben, sobald die App installiert ist.</Step>
      </ol>
    </Card>
  );
}

// ───────────── Desktop-Steuerung ─────────────
interface DesktopReport { capabilities: { backend: string | null; xvfb: boolean; xdotool: boolean; screenshot: string | null; gpu: string | null; blender: string | null; unreal: string | null; ramGb: number; cpus: number; missing: string[] }; installed: string[]; test: { ok: boolean; screenshotBytes: number; clicked: boolean; error: string | null }; at: string; worker: string }
function DesktopCard() {
  const report = useDoc<DesktopReport>(cloud.value ? 'meta/desktop' : null);
  const [busy, setBusy] = useState(false);
  const vision = models.value.filter((model) => model.enabled && !model.stale && model.costClass !== 'paid' && model.capabilities.includes('vision'));
  const caps = report?.capabilities ?? (workers.value.find((worker) => (worker as unknown as { capabilities?: { desktop?: DesktopReport['capabilities'] } }).capabilities?.desktop) as unknown as { capabilities?: { desktop?: DesktopReport['capabilities'] } } | undefined)?.capabilities?.desktop ?? null;
  const row = (label: string, ok: boolean | null, detail: string) => <div class="ext-cap" key={label}><span class={`ext-dot ${ok == null ? 'u' : ok ? 'y' : 'n'}`} /><span>{label}</span><small class="muted">{detail}</small></div>;
  return (
    <Card title={<span class="row-gap"><Icon name="monitor" size={16} />Desktop-Steuerung</span>} actions={<Pill tone={report?.test.ok && vision.length ? 'blue' : 'neutral'} dot>{report?.test.ok ? (vision.length ? 'Grundlage bereit' : 'Vision-Modell fehlt') : 'vorbereitet'}</Pill>}>
      <p class="small muted">Agenten sollen Programme mit Bildschirm, Maus und Tastatur bedienen können – in einer isolierten Umgebung, nie auf deinem Rechner. Umgesetzt: Schnittstelle, virtueller Linux-Bildschirm (Xvfb), Fähigkeitserkennung, Worker-Test. Die Agentenwerkzeuge werden erst freigeschaltet, wenn Test und ein kostenloses Vision-Modell bereit sind.</p>
      <div class="ext-caps">
        {row('Virtueller Bildschirm', caps ? caps.xvfb || caps.backend === 'x11' : null, caps ? (caps.backend ?? 'keiner') : 'noch nicht geprüft')}
        {row('Maus & Tastatur', caps ? caps.xdotool : null, caps ? (caps.xdotool ? 'xdotool' : 'fehlt') : 'noch nicht geprüft')}
        {row('Bildschirmfoto', caps ? Boolean(caps.screenshot) : null, caps?.screenshot ?? (caps ? 'fehlt' : 'noch nicht geprüft'))}
        {row('Praxistest im Worker', report ? report.test.ok : null, report ? (report.test.ok ? `Bild ${Math.round(report.test.screenshotBytes / 1024)} KB, Klick ok · ${relTime(report.at)}` : report.test.error ?? 'fehlgeschlagen') : 'noch nicht ausgeführt')}
        {row('Vision-Modell (kostenlos)', vision.length > 0, vision.length ? vision.slice(0, 2).map((model) => model.label.split('/').pop()).join(', ') : 'keins mit Bildverständnis aktiv – z. B. Gemini Flash im Model Hub aktivieren')}
        {row('Blender', caps ? true : null, 'wird im Worker bei Bedarf geladen (CPU-Rendering)')}
        {row('Unreal Engine', caps ? Boolean(caps.unreal) : false, caps?.unreal ? caps.unreal : 'nicht auf kostenlosen Runnern (≈ 100 GB, meist GPU)')}
        {row('GPU', caps ? Boolean(caps.gpu) : null, caps?.gpu ?? 'keine (kostenlose Runner haben keine GPU)')}
      </div>
      <div class="row-gap"><Button size="sm" variant="primary" loading={busy} disabled={!effectiveSettings.value.github?.installedAt || !secrets.value} onClick={() => busyRun(setBusy, () => dispatchWorkerTask('desktop-probe'), 'Worker gestartet – Ergebnis in ca. 1–2 min.')}>Im Worker testen</Button>{report ? <small class="muted">{report.worker}{report.installed.length ? ` · installiert: ${report.installed.join(', ')}` : ''}</small> : null}</div>
      <details class="ext-envs"><summary>Ausführungsumgebungen im Vergleich</summary>
        <div class="ext-env-list">{DESKTOP_ENVIRONMENTS.map((env) => <div key={env.id} class="ext-env"><strong>{env.name}</strong><span>{env.cost}</span><small class="muted">Desktop: {env.desktop} · {env.persistent ? 'dauerhaft' : 'je Lauf neu'} · GPU: {env.gpu ? 'ja' : 'nein'}</small><small>{env.notes}</small></div>)}</div>
      </details>
    </Card>
  );
}

export function ExtensionsView() {
  return (
    <div class="content">
      <PageHeader title="Erweiterungen">Web-Push, GitHub App und Desktop-Steuerung – mit allem, was noch fehlt, Schritt für Schritt.</PageHeader>
      {!cloud.value ? <div class="run-note"><Icon name="cloud" size={15} /> Bitte anmelden – diese Funktionen brauchen die Cloud-Datenbank.</div> : null}
      <PushCard />
      <NotificationSettings />
      <GitHubAppCard />
      <DesktopCard />
    </div>
  );
}

// ───────────── Benachrichtigungen: Kategorien, Ruhezeit, Projekte, Verlauf ─────────────
function NotificationSettings() {
  const doc = useDoc<{ prefs?: NotifyPrefs & Record<string, unknown> }>(cloud.value ? 'meta/push' : null);
  const history = useDoc<{ items?: NotificationRecord[] }>(cloud.value ? 'meta/notifications' : null);
  const prefs = (doc?.prefs ?? {}) as NotifyPrefs;
  const save = (patch: Record<string, unknown>) => void db.value?.increment('meta/push', Object.fromEntries(Object.entries(patch).map(([key, value]) => [`prefs.${key}`, value])), {}).catch((error) => toast(errorMessage(error), 'error'));
  const quiet = prefs.quiet ?? null;
  const zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin'; } catch { return 'Europe/Berlin'; } })();
  const [showAll, setShowAll] = useState(false);
  const items = history?.items ?? [];
  return (
    <Card title={<span class="row-gap"><Icon name="bell" size={16} />Benachrichtigungen</span>}>
      <p class="small muted">Was dich erreichen soll. Gilt für Web-Push vom Cloud-Worker; jede Meldung landet zusätzlich im Verlauf unten.</p>
      <div class="notify-cats">
        {(Object.keys(CATEGORIES) as NotifyCategory[]).map((category) => (
          <Toggle key={category} checked={categoryEnabled(prefs, category)} disabled={!cloud.value} onChange={(value) => save({ [`categories.${category}`]: value })} label={CATEGORIES[category].label} description={`${CATEGORIES[category].description}${CATEGORIES[category].priority === 'high' ? ' · dringend' : ''}`} />
        ))}
      </div>
      <h3 class="notify-h">Ruhezeit</h3>
      <Toggle checked={Boolean(quiet)} disabled={!cloud.value} onChange={(value) => save({ quiet: value ? { from: '22:00', to: '07:00', timeZone: zone, allowUrgent: true } : null })} label="Nachts nicht stören" description={quiet ? `${quiet.from}–${quiet.to} (${quiet.timeZone})` : 'Aus'} />
      {quiet ? (
        <div class="row-wrap notify-quiet">
          <Field label="Von"><input type="time" value={quiet.from} onChange={(event) => save({ quiet: { ...quiet, from: (event.target as HTMLInputElement).value } })} /></Field>
          <Field label="Bis"><input type="time" value={quiet.to} onChange={(event) => save({ quiet: { ...quiet, to: (event.target as HTMLInputElement).value } })} /></Field>
          <Toggle checked={quiet.allowUrgent} onChange={(value) => save({ quiet: { ...quiet, allowUrgent: value } })} label="Dringendes trotzdem" description="Freigaben, Fehler, fehlende Schlüssel" />
        </div>
      ) : null}
      {projects.value.length ? <>
        <h3 class="notify-h">Projekte stummschalten</h3>
        <div class="ext-prefs">{projects.value.map((project) => {
          const muted = prefs.mutedProjects?.includes(project.id) ?? false;
          return <label key={project.id} class="chip-check"><input type="checkbox" checked={muted} onChange={(event) => { const on = (event.target as HTMLInputElement).checked; save({ mutedProjects: on ? [...(prefs.mutedProjects ?? []), project.id] : (prefs.mutedProjects ?? []).filter((id) => id !== project.id) }); }} />{project.name}</label>;
        })}</div>
      </> : null}
      <h3 class="notify-h">Verlauf</h3>
      {!items.length ? <p class="muted small">Noch keine Benachrichtigungen.</p> : (
        <ul class="notify-log">
          {(showAll ? items : items.slice(0, 5)).map((item) => (
            <li key={item.at + item.title}><strong>{item.title}</strong><span>{item.body}</span><small class="muted">{relTime(item.at)} · {CATEGORIES[item.category]?.label ?? item.category} · {item.sent ? `an ${item.sent} Gerät${item.sent === 1 ? '' : 'e'} gesendet` : `nicht gesendet: ${item.skipped ?? 'unbekannt'}`}</small></li>
          ))}
        </ul>
      )}
      {items.length > 5 ? <button type="button" class="link small" onClick={() => setShowAll(!showAll)}>{showAll ? 'Weniger' : `Alle ${items.length} zeigen`}</button> : null}
    </Card>
  );
}
