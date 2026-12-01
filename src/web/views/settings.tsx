import { EMPTY_PERSONALIZATION, PERSONALIZATION_MAX, type Personalization } from '../../core/personalization';
import { useEffect, useState } from 'preact/hooks';
import { DEFAULT_RESOURCE_PROTECTION } from '../../core/types';
import { navigate } from '../hooks';
import { currentRefreshToken, firebaseConfig, signOutUser } from '../services/firebase';
import { maskSecret } from '../services/vault';
import { cloud, db, effectiveSettings, lockVault, saveSettings, secrets, setSecret, toast, unlockVault, user, vaultBlob } from '../state';
import { Icon } from '../ui/icons';
import { Button, Card, Field, PageHeader, Pill, Toggle, useConfirm } from '../ui/primitives';

export function VaultUnlock({ onDone }: { onDone?: () => void }) {
  const [passphrase, setPassphrase] = useState(''); const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const exists = Boolean(vaultBlob.value);
  if (secrets.value) return (
    <div class="stack">
      <p class="run-note"><Icon name="unlock" size={15} /> Der Tresor ist entsperrt. Schlüssel bleiben nur im Arbeitsspeicher dieses Tabs, bis du ihn sperrst oder die Seite schließt.</p>
      <Button icon="lock" onClick={() => { lockVault(); onDone?.(); }}>Jetzt sperren</Button>
    </div>
  );
  return (
    <form class="stack" onSubmit={async (event) => {
      event.preventDefault(); setError(null);
      if (!exists && passphrase !== confirm) { setError('Die Passphrasen stimmen nicht überein.'); return; }
      setBusy(true);
      try { await unlockVault(passphrase); toast(exists ? 'Tresor entsperrt.' : 'Tresor angelegt.', 'success'); onDone?.(); }
      catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      finally { setBusy(false); }
    }}>
      <p class="muted">{exists ? 'Gib deine Tresor-Passphrase ein. Sie verlässt dieses Gerät nie.' : 'Lege eine Passphrase für deinen Schlüsseltresor fest. API-Schlüssel und GitHub-Token werden damit im Browser verschlüsselt (AES-256-GCM); gespeichert wird nur der Chiffretext. Die Passphrase ist nicht wiederherstellbar.'}</p>
      <Field label="Passphrase"><input type="password" autoComplete={exists ? 'current-password' : 'new-password'} value={passphrase} minLength={10} required onInput={(event) => setPassphrase((event.target as HTMLInputElement).value)} /></Field>
      {!exists ? <Field label="Passphrase wiederholen"><input type="password" autoComplete="new-password" value={confirm} minLength={10} required onInput={(event) => setConfirm((event.target as HTMLInputElement).value)} /></Field> : null}
      {error ? <p class="run-note error">{error}</p> : null}
      <Button type="submit" variant="primary" icon="unlock" loading={busy}>{exists ? 'Entsperren' : 'Tresor anlegen'}</Button>
    </form>
  );
}

/** Eigene Anweisungen: ein freier Text, den Chat und Agenten in jeder Antwort berücksichtigen. */
function PersonalizationCard() {
  const saved = effectiveSettings.value.personalization ?? EMPTY_PERSONALIZATION;
  const [draft, setDraft] = useState<Personalization>(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(saved); }, [saved.updatedAt]);
  const dirty = draft.text !== saved.text || draft.assistantName !== saved.assistantName || draft.userName !== saved.userName || draft.enabled !== saved.enabled;
  const save = async () => { setBusy(true); try { await saveSettings({ personalization: { ...draft, text: draft.text.slice(0, PERSONALIZATION_MAX), updatedAt: new Date().toISOString() } }); toast('Gespeichert – gilt ab der nächsten Nachricht.', 'success'); } finally { setBusy(false); } };
  return (
    <Card title="Eigene Anweisungen" class="personal-card">
      <p class="muted small">Schreib einfach auf, was die KI über dich und deine Wünsche wissen soll. Gilt im Chat und für alle Agenten.</p>
      <div class="personal-names">
        <Field label="Name der KI"><input value={draft.assistantName} maxLength={60} placeholder="z. B. Nova" onInput={(event) => setDraft({ ...draft, assistantName: (event.target as HTMLInputElement).value })} /></Field>
        <Field label="So nennt sie dich"><input value={draft.userName} maxLength={60} placeholder="z. B. Alex" onInput={(event) => setDraft({ ...draft, userName: (event.target as HTMLInputElement).value })} /></Field>
      </div>
      <Field label="Alles Weitere" hint={`${draft.text.length.toLocaleString('de-DE')} / ${PERSONALIZATION_MAX.toLocaleString('de-DE')} Zeichen`}>
        <textarea class="personal-text" rows={8} maxLength={PERSONALIZATION_MAX} value={draft.text} aria-label="Eigene Anweisungen"
          placeholder={'Zum Beispiel:\nDuze mich und antworte locker, aber auf den Punkt.\nIch bin Einsteiger beim Programmieren – erklär Fachbegriffe kurz.\nAm liebsten Stichpunkte statt langer Absätze.\nIch arbeite meist mit TypeScript und Preact.'}
          onInput={(event) => setDraft({ ...draft, text: (event.target as HTMLTextAreaElement).value })} />
      </Field>
      <Toggle checked={draft.enabled} onChange={(value) => setDraft({ ...draft, enabled: value })} label="Anweisungen verwenden" />
      <div class="sheet-actions"><Button variant="primary" icon="check" loading={busy} disabled={!dirty} onClick={() => void save()}>Speichern</Button></div>
    </Card>
  );
}

export function SettingsView({ onLogin }: { onLogin: () => void }) {
  const settings = effectiveSettings.value;
  const protection = settings.resourceProtection;
  const { ask, dialog } = useConfirm();
  const [newSecret, setNewSecret] = useState({ name: '', value: '' });
  const setProtection = (patch: Partial<typeof protection>) => void saveSettings({ resourceProtection: { ...protection, ...patch } });
  const setThreshold = (key: keyof typeof protection.thresholds, value: number) => setProtection({ thresholds: { ...protection.thresholds, [key]: value } });
  return (
    <div class="content">
      <PageHeader title="Einstellungen" />

      <PersonalizationCard />

      <Card title="Konto">
        {user.value ? (
          <div class="row-between"><div><strong>{user.value.displayName ?? user.value.email}</strong><p class="muted small">{user.value.email} · Daten unter users/{user.value.uid.slice(0, 8)}… in Firestore</p></div><Button icon="logout" onClick={async () => { if (await ask('Abmelden?', 'Laufende Cloud-Aufträge arbeiten weiter. Lokale Kopien bleiben im Browser-Cache.', 'Abmelden')) await signOutUser(); }}>Abmelden</Button></div>
        ) : <div class="row-between"><p class="muted">Nicht angemeldet – Daten bleiben lokal auf diesem Gerät.</p><Button variant="primary" onClick={onLogin}>Anmelden</Button></div>}
        {cloud.value ? <Button variant="ghost" icon="settings" onClick={() => navigate('setup')}>Einrichtungsassistent öffnen</Button> : null}
      </Card>

      <Card title={<span>Kostenkontrolle <Pill tone={settings.costPolicy.zeroCostMode ? 'green' : 'red'} dot>{settings.costPolicy.zeroCostMode ? 'ZERO_COST_MODE' : 'Kostenpflichtig erlaubt'}</Pill></span>}>
        <dl class="kv">
          <dt>ZERO_COST_MODE</dt><dd>{String(settings.costPolicy.zeroCostMode).toUpperCase()}</dd>
          <dt>COST_POLICY</dt><dd>{settings.costPolicy.policy}</dd>
          <dt>PAID_SERVICES_ALLOWED</dt><dd>{String(settings.costPolicy.paidServicesAllowed).toUpperCase()}</dd>
          <dt>AUTOMATIC_PAID_FALLBACK</dt><dd>{String(settings.costPolicy.automaticPaidFallback).toUpperCase()}</dd>
        </dl>
        <p class="muted small">Im Zero-Cost-Modus blockiert der Resource Manager jeden kostenpflichtigen Modellaufruf vor dem Netzwerkzugriff – im Browser und im Cloud-Worker. Ein automatischer kostenpflichtiger Ersatz ist nie aktiv.</p>
        <Toggle checked={settings.costPolicy.zeroCostMode} label="Zero-Cost-Modus" description="Ausschalten erlaubt kostenpflichtige Modelle nur nach ausdrücklicher Bestätigung." onChange={async (value) => {
          if (!value && !(await ask('Kostenpflichtige Dienste erlauben?', 'Dann können Modelle mit Kosten verwendet werden, wenn du sie auswählst. Automatische kostenpflichtige Ersatzmodelle bleiben ausgeschaltet.', 'Erlauben', true))) return;
          await saveSettings({ costPolicy: { ...settings.costPolicy, zeroCostMode: value, policy: value ? 'FREE_ONLY' : 'ALLOW_PAID', paidServicesAllowed: !value, automaticPaidFallback: false } });
        }} />
      </Card>

      <Card title="Resource Protection">
        <Toggle checked={protection.enabled} onChange={(value) => setProtection({ enabled: value })} label="Resource Protection" description="Schützt kostenlose Kontingente automatisch." />
        <Toggle checked={protection.autoPause} onChange={(value) => setProtection({ autoPause: value })} label="Automatische Task-Pausierung" description="Vor kritischen Limits wird gesichert und pausiert." />
        <Toggle checked={protection.blockPaidFallbacks} disabled onChange={() => undefined} label="Kostenpflichtige Fallbacks blockieren" description="Alle bezahlten Anbieter sind als Ersatz blockiert (fest aktiv)." />
        <Toggle checked={protection.autoModelSwitch} onChange={(value) => setProtection({ autoModelSwitch: value })} label="Automatischer Modellwechsel" description="Nur bei geeigneter kostenloser Alternative mit gleichen Fähigkeiten." />
        <Toggle checked={protection.checkpointBeforeEnd} onChange={(value) => setProtection({ checkpointBeforeEnd: value })} label="Checkpoint vor Ressourcenende" description="Automatische Zustandssicherung vor Sitzungs- und Kontingentende." />
        <div class="thresholds">
          {([['warn', 'Warnung'], ['critical', 'Kritisch'], ['blockNew', 'Neue Tasks blockieren'], ['pauseActive', 'Aktive Tasks sichern & pausieren']] as const).map(([key, label]) => (
            <Field key={key} label={`${label}: ${Math.round(protection.thresholds[key] * 100)} %`}><input type="range" min={50} max={99} value={Math.round(protection.thresholds[key] * 100)} onChange={(event) => setThreshold(key, Number((event.target as HTMLInputElement).value) / 100)} /></Field>
          ))}
          <Field label={`Sicherheitsreserve vor Sitzungsende: ${protection.sessionSafetyMarginMin} min`}><input type="range" min={10} max={90} value={protection.sessionSafetyMarginMin} onChange={(event) => setProtection({ sessionSafetyMarginMin: Number((event.target as HTMLInputElement).value) })} /></Field>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void saveSettings({ resourceProtection: DEFAULT_RESOURCE_PROTECTION })}>Standardwerte (80/90/95/98 %)</Button>
      </Card>

      <Card title="Worker-Budget">
        <p class="muted small">Begrenzt die kostenlose Rechenzeit, die Agentix pro Tag in GitHub Actions verwendet, und die Anzahl verketteter Sitzungen pro Auftrag.</p>
        <div class="grid2">
          <Field label="Max. Worker-Laufzeit pro Tag (min)"><input type="number" min={30} max={1440} value={settings.workerBudget.maxRuntimeMinPerDay} onChange={(event) => void saveSettings({ workerBudget: { ...settings.workerBudget, maxRuntimeMinPerDay: Number((event.target as HTMLInputElement).value) } })} /></Field>
          <Field label="Max. Sitzungen pro Auftrag"><input type="number" min={1} max={40} value={settings.workerBudget.maxChainLength} onChange={(event) => void saveSettings({ workerBudget: { ...settings.workerBudget, maxChainLength: Number((event.target as HTMLInputElement).value) } })} /></Field>
          <Field label="Max. Sitzungsdauer (min, ≤ 335)" hint="GitHub-Jobs enden nach 6 h; Reserve wird automatisch abgezogen."><input type="number" min={20} max={335} value={settings.workerBudget.maxSessionMin} onChange={(event) => void saveSettings({ workerBudget: { ...settings.workerBudget, maxSessionMin: Math.min(335, Number((event.target as HTMLInputElement).value)) } })} /></Field>
        </div>
      </Card>

      <Card title="Schlüsseltresor">
        <VaultUnlock />
        {secrets.value ? (
          <div class="secret-list">
            {Object.keys(secrets.value).sort().map((name) => <div class="res-row" key={name}><code>{name}</code><span class="muted">{maskSecret(secrets.value![name])}</span><Button size="sm" variant="ghost" icon="trash" onClick={async () => { if (await ask('Schlüssel entfernen?', `${name} wird aus dem Tresor gelöscht. Bereits gesetzte GitHub-Secrets bleiben bestehen.`, 'Entfernen', true)) await setSecret(name, null); }}>Entfernen</Button></div>)}
            <form class="row-wrap" onSubmit={(event) => { event.preventDefault(); if (!/^[A-Z][A-Z0-9_]{2,60}$/.test(newSecret.name)) { toast('Name in GROSSBUCHSTABEN, z. B. TAVILY_API_KEY', 'error'); return; } void setSecret(newSecret.name, newSecret.value).then(() => setNewSecret({ name: '', value: '' })); }}>
              <input placeholder="NAME (z. B. TAVILY_API_KEY)" value={newSecret.name} onInput={(event) => setNewSecret({ ...newSecret, name: (event.target as HTMLInputElement).value.toUpperCase() })} />
              <input type="password" placeholder="Wert" value={newSecret.value} onInput={(event) => setNewSecret({ ...newSecret, value: (event.target as HTMLInputElement).value })} />
              <Button type="submit" size="sm" icon="key">Speichern</Button>
            </form>
          </div>
        ) : null}
      </Card>

      {cloud.value ? (
        <Card title="Optionaler lokaler Worker">
          <p class="muted small">Nicht nötig für den Cloud-Betrieb. Nützlich für lokale Ollama-Modelle, eine eigene GPU oder Unreal-Builds auf deinem PC. Der lokale Worker nutzt denselben Runner, dieselbe Warteschlange und dieselben Checkpoints wie die Cloud-Worker und läuft nur, solange du ihn startest.</p>
          <ol class="steps-list small"><li>Konfiguration herunterladen (enthält deinen Anmelde-Token – wie ein Passwort behandeln).</li><li>Repository als ZIP von GitHub laden und entpacken, Datei daneben oder in „Downloads“ ablegen.</li><li>Unter Windows <code>start-local-worker.bat</code> doppelklicken (Node.js 22+ erforderlich).</li></ol>
          <Button icon="download" onClick={async () => {
            if (!(await ask('Konfiguration herunterladen?', 'Die Datei enthält einen langlebigen Anmelde-Token für dein Konto. Gib sie nicht weiter und lösche sie, wenn du den lokalen Worker nicht mehr brauchst.', 'Herunterladen'))) return;
            const lines = [`AGENTIX_FIREBASE_API_KEY=${firebaseConfig.apiKey ?? ''}`, `AGENTIX_FIREBASE_PROJECT_ID=${firebaseConfig.projectId ?? ''}`, `AGENTIX_REFRESH_TOKEN=${currentRefreshToken() ?? ''}`, 'AGENTIX_WORKER_KIND=local', ...Object.entries(secrets.value ?? {}).filter(([name]) => /_API_KEY$|^HF_TOKEN$|^SEARXNG_URL$/.test(name)).map(([name, value]) => `${name}=${value}`)];
            const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([`${lines.join('\n')}\n`], { type: 'text/plain' })); link.download = 'agentix-local.env'; link.click();
          }}>Konfiguration herunterladen</Button>
          {!secrets.value ? <p class="muted small">Tresor entsperren, damit Provider-Schlüssel mit in die Datei übernommen werden.</p> : null}
        </Card>
      ) : null}

      <Card title="Modellwechsel">
        <p class="muted small">Standard für neue Agentenaufträge, wenn ein Modell sein kostenloses Kontingent erreicht oder ausfällt. Je Auftrag änderbar.</p>
        <select value={settings.modelSwitch?.mode ?? 'auto'} aria-label="Standard-Wechselmodus" onChange={(event) => void saveSettings({ modelSwitch: { mode: (event.target as HTMLSelectElement).value as 'auto' | 'ask' | 'lock', lockedModel: null } })}>
          <option value="auto">Automatic Smart Switch – bestes geeignetes kostenloses Modell übernimmt</option>
          <option value="ask">Ask Before Switching – Vorschläge, du wählst</option>
          <option value="lock">Manual Model Lock – Modell je Auftrag festlegen</option>
        </select>
      </Card>
      <Card title="Benachrichtigungen">
        <Toggle checked={settings.notifications?.enabled ?? true} onChange={(value) => void saveSettings({ notifications: { enabled: value, system: settings.notifications?.system ?? false } })} label="Hinweise in der App" description="Wenn ein Auftrag fertig ist, scheitert oder eine Freigabe bzw. Modellauswahl braucht." />
        <Toggle checked={settings.notifications?.system ?? false} onChange={async (value) => {
          if (value) { const { requestNotificationPermission } = await import('../services/notify'); const permission = await requestNotificationPermission(); if (permission !== 'granted') { toast(permission === 'unsupported' ? 'Dieses Gerät unterstützt keine Systembenachrichtigungen (auf dem iPhone nur als Homescreen-App).' : 'Benachrichtigungen wurden nicht erlaubt.', 'error'); return; } }
          await saveSettings({ notifications: { enabled: settings.notifications?.enabled ?? true, system: value } });
        }} label="Systembenachrichtigungen" description="Zusätzlich als Mitteilung, solange die App im Hintergrund geöffnet ist. Bei vollständig geschlossener App gibt es keine Mitteilung (dafür wäre ein Push-Server nötig)." />
      </Card>
      <Card title="Darstellung">
        <div class="segmented" role="radiogroup" aria-label="Farbschema">
          {(['system', 'light', 'dark'] as const).map((theme) => <button type="button" key={theme} role="radio" aria-checked={settings.theme === theme} class={settings.theme === theme ? 'active' : ''} onClick={() => void saveSettings({ theme })}>{({ system: 'System', light: 'Hell', dark: 'Dunkel' })[theme]}</button>)}
        </div>
      </Card>

      <Card title="Daten">
        <div class="row-wrap">
          <Button icon="download" onClick={async () => {
            const store = db.value!; const out: Record<string, unknown> = { exportedAt: new Date().toISOString(), version: 2 };
            for (const name of ['settings', 'projects', 'chats', 'providers', 'models', 'runs']) out[name] = await store.query(name);
            const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
            const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `agentix-export-${new Date().toISOString().slice(0, 10)}.json`; link.click();
          }}>Workspace exportieren (ohne Schlüssel)</Button>
        </div>
        <p class="muted small">Der Export enthält Metadaten (Projekte, Chats, Aufträge, Provider ohne Schlüssel, Modelle). Der Tresor wird nie exportiert.</p>
      </Card>
      {dialog}
    </div>
  );
}
