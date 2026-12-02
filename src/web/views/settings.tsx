import type { SettingsSection } from './settingsShell';
import { EMPTY_MEMORY, MEMORY_KIND_LABEL } from '../../core/memory';
import { addMemory, editMemory, forgetAll, forgetMemory, setMemoryEnabled, togglePin } from '../services/memory';
import { EMPTY_PERSONALIZATION, PERSONALIZATION_MAX, type Personalization } from '../../core/personalization';
import { useEffect, useState } from 'preact/hooks';
import { DEFAULT_RESOURCE_PROTECTION } from '../../core/types';
import { navigate } from '../hooks';
import { currentRefreshToken, firebaseConfig, signOutUser } from '../services/firebase';
import { maskSecret } from '../services/vault';
import { chats, createPassphraseSafe, memory, openPassphraseSafe, recoveryBlob, removePassphraseSafe, resetVault, vaultPassphraseKnown, cloud, db, effectiveSettings, lockVault, saveSettings, secrets, setSecret, toast, unlockVault, user, vaultBlob, budgetDoc, models, runs } from '../state';
import { isZeroCost } from '../../core/costPolicy';
import { Icon } from '../ui/icons';
import { copyText } from '../ui/markdown';
import { Button, Card, Field, IconButton, Meter, PageHeader, Pill, Toggle, useConfirm } from '../ui/primitives';

/** Passphrasen-Safe anlegen (nur bei entsperrtem Tresor) oder ändern. */
function SafeSetup() {
  const [password, setPassword] = useState(''); const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(!recoveryBlob.value);
  const { ask, dialog } = useConfirm();
  if (!open) return (
    <div class="safe-state">
      <span class="safe-badge"><Icon name="shield" size={16} /></span>
      <div><strong>Passphrasen-Safe aktiv</strong><small class="muted">Passphrase vergessen? Beim Entsperren „Passphrase vergessen?“ wählen und das Safe-Passwort eingeben.</small></div>
      <div class="safe-actions"><Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Neu sichern</Button><Button size="sm" variant="ghost" icon="trash" onClick={async () => { if (await ask('Safe entfernen?', 'Dann gibt es keine Wiederherstellung mehr, falls du die Passphrase vergisst.', 'Entfernen', true)) await removePassphraseSafe(); }}>Entfernen</Button></div>
      {dialog}
    </div>
  );
  return (
    <form class="safe-setup" onSubmit={async (event) => {
      event.preventDefault(); setError(null);
      if (password !== confirm) { setError('Die Passwörter stimmen nicht überein.'); return; }
      setBusy(true);
      try { await createPassphraseSafe(password); setPassword(''); setConfirm(''); setOpen(false); toast('Passphrase sicher im Safe abgelegt.', 'success'); }
      catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      finally { setBusy(false); }
    }}>
      <div class="safe-head"><span class="safe-badge"><Icon name="shield" size={16} /></span><div><strong>Passphrasen-Safe</strong><small class="muted">Sichert deine Tresor-Passphrase mit einem zweiten Passwort, damit du sie nie verlierst. Wähle ein anderes Passwort, das du dir sicher merkst.</small></div></div>
      <input type="text" autoComplete="username" value="Agentix Safe" readOnly hidden aria-hidden="true" />
      <Field label="Safe-Passwort (mind. 10 Zeichen)"><input type="password" autoComplete="new-password" minLength={10} required value={password} onInput={(event) => setPassword((event.target as HTMLInputElement).value)} /></Field>
      <Field label="Safe-Passwort wiederholen"><input type="password" autoComplete="new-password" minLength={10} required value={confirm} onInput={(event) => setConfirm((event.target as HTMLInputElement).value)} /></Field>
      {error ? <p class="run-note error">{error}</p> : null}
      <div class="sheet-actions">{recoveryBlob.value ? <Button variant="ghost" onClick={() => setOpen(false)}>Abbrechen</Button> : null}<Button type="submit" variant="primary" icon="shield" loading={busy}>Im Safe sichern</Button></div>
    </form>
  );
}

/** Passphrase mit dem Safe-Passwort wiederherstellen, anzeigen, kopieren und direkt entsperren. */
function SafeRecover({ onUnlocked }: { onUnlocked: () => void }) {
  const [password, setPassword] = useState('');
  const [phrase, setPhrase] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  if (phrase) return (
    <div class="safe-reveal">
      <p class="muted small">Deine Tresor-Passphrase:</p>
      <div class="safe-phrase"><code>{shown ? phrase : '•'.repeat(Math.min(24, phrase.length))}</code>
        <IconButton icon={shown ? 'lock' : 'unlock'} label={shown ? 'Verbergen' : 'Anzeigen'} onClick={() => setShown(!shown)} />
        <IconButton icon="copy" label="Kopieren" onClick={() => void copyText(phrase).then(() => toast('Passphrase kopiert – Zwischenablage nach dem Einfügen leeren.', 'success'))} />
      </div>
      <Button variant="primary" icon="unlock" loading={busy} onClick={async () => { setBusy(true); try { await unlockVault(phrase); toast('Tresor entsperrt.', 'success'); onUnlocked(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); } }}>Damit entsperren</Button>
      {error ? <p class="run-note error">{error}</p> : null}
    </div>
  );
  return (
    <form class="stack" onSubmit={async (event) => { event.preventDefault(); setError(null); setBusy(true); try { setPhrase(await openPassphraseSafe(password)); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); } }}>
      <input type="text" autoComplete="username" value="Agentix Safe" readOnly hidden aria-hidden="true" />
      <Field label="Safe-Passwort"><input type="password" autoComplete="current-password" required value={password} onInput={(event) => setPassword((event.target as HTMLInputElement).value)} /></Field>
      {error ? <p class="run-note error">{error}</p> : null}
      <Button type="submit" icon="shield" loading={busy}>Safe öffnen</Button>
    </form>
  );
}

export function VaultUnlock({ onDone }: { onDone?: () => void }) {
  const [passphrase, setPassphrase] = useState(''); const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [recover, setRecover] = useState(false);
  const { ask: askReset, dialog: resetDialog } = useConfirm();
  const exists = Boolean(vaultBlob.value);
  if (secrets.value) return (
    <div class="stack">
      <p class="run-note"><Icon name="unlock" size={15} /> Tresor entsperrt – Schlüssel bleiben nur in diesem Tab, bis du sperrst.</p>
      {vaultPassphraseKnown() ? <SafeSetup /> : null}
      <Button icon="lock" onClick={() => { lockVault(); onDone?.(); }}>Jetzt sperren</Button>
    </div>
  );
  if (recover && !recoveryBlob.value) return (
    <div class="stack">
      <p class="run-note"><Icon name="info" size={15} /> Für diesen Tresor wurde kein Passphrasen-Safe angelegt, und die Passphrase selbst ist nirgends gespeichert – das schützt deine Schlüssel. Du kannst den Tresor zurücksetzen und die Schlüssel neu eintragen. Bereits an GitHub übertragene Worker-Secrets bleiben dort erhalten.</p>
      <Button variant="danger" icon="trash" onClick={async () => { if (await askReset('Tresor zurücksetzen?', 'Alle im Tresor gespeicherten Schlüssel werden gelöscht. Danach legst du eine neue Passphrase an.', 'Zurücksetzen', true)) { await resetVault(); setRecover(false); } }}>Tresor zurücksetzen</Button>
      <button type="button" class="link small" onClick={() => setRecover(false)}>Zurück zur Passphrase</button>
      {resetDialog}
    </div>
  );
  if (recover) return (
    <div class="stack">
      <p class="muted">Gib dein Safe-Passwort ein, um die Tresor-Passphrase wiederherzustellen.</p>
      <SafeRecover onUnlocked={() => onDone?.()} />
      <button type="button" class="link small" onClick={() => setRecover(false)}>Zurück zur Passphrase</button>
    </div>
  );
  return (
    <form class="stack" onSubmit={async (event) => {
      event.preventDefault(); setError(null);
      if (!exists && passphrase !== confirm) { setError('Die Passphrasen stimmen nicht überein.'); return; }
      setBusy(true);
      try { await unlockVault(passphrase); toast(exists ? 'Tresor entsperrt.' : 'Tresor angelegt – sichere die Passphrase jetzt im Safe.', 'success'); if (exists) onDone?.(); }
      catch (err) { setError(err instanceof Error ? err.message : String(err)); }
      finally { setBusy(false); }
    }}>
      <p class="muted">{exists ? 'Gib deine Tresor-Passphrase ein. Sie verlässt dieses Gerät nie.' : 'Lege eine Passphrase für deinen Schlüsseltresor fest. Schlüssel werden damit im Browser verschlüsselt (AES-256-GCM). Danach kannst du sie im Passphrasen-Safe sichern.'}</p>
      <input type="text" autoComplete="username" value="Agentix Tresor" readOnly hidden aria-hidden="true" />
      <Field label="Passphrase"><input type="password" autoComplete={exists ? 'current-password' : 'new-password'} value={passphrase} minLength={10} required onInput={(event) => setPassphrase((event.target as HTMLInputElement).value)} /></Field>
      {!exists ? <Field label="Passphrase wiederholen"><input type="password" autoComplete="new-password" value={confirm} minLength={10} required onInput={(event) => setConfirm((event.target as HTMLInputElement).value)} /></Field> : null}
      {error ? <p class="run-note error">{error}</p> : null}
      <Button type="submit" variant="primary" icon="unlock" loading={busy}>{exists ? 'Entsperren' : 'Tresor anlegen'}</Button>
      {exists ? <button type="button" class="link small" onClick={() => setRecover(true)}>{recoveryBlob.value ? 'Passphrase vergessen? Mit Safe-Passwort wiederherstellen' : 'Passphrase vergessen?'}</button> : null}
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

/** Gedächtnis: was Agentix aus Gesprächen behalten hat – sichtbar, bearbeitbar, löschbar. */
function MemoryCard() {
  const store = memory.value ?? EMPTY_MEMORY;
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const { ask, dialog } = useConfirm();
  const list = [...store.items].filter((item) => !query || item.text.toLowerCase().includes(query.toLowerCase())).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  const summaries = chats.value.filter((chat) => chat.summary).length;
  return (
    <Card title={<span>Gedächtnis <Pill tone={store.enabled ? 'green' : undefined}>{store.items.length} Erinnerungen</Pill></span>} class="memory-card">
      <p class="muted small">Agentix merkt sich Wichtiges aus deinen Chats (Vorlieben, Projekte, Ziele) und nutzt passende Erinnerungen und Zusammenfassungen anderer Chats ({summaries}) – im Chat und in Agentenaufträgen. Geheimnisse wie Passwörter werden nie gespeichert.</p>
      <Toggle checked={store.enabled} onChange={(value) => void setMemoryEnabled(value)} label="Gedächtnis verwenden" description="Aus: nichts wird gemerkt oder abgerufen." />
      <form class="memory-add" onSubmit={(event) => { event.preventDefault(); if (draft.trim().length < 4) return; void addMemory(draft).then(() => { setDraft(''); toast('Gemerkt.', 'success'); }); }}>
        <input value={draft} maxLength={400} placeholder="Etwas selbst hinzufügen, z. B. „Ich nutze am liebsten TypeScript.“" onInput={(event) => setDraft((event.target as HTMLInputElement).value)} aria-label="Erinnerung hinzufügen" />
        <Button type="submit" icon="plus" disabled={draft.trim().length < 4}>Merken</Button>
      </form>
      {store.items.length > 6 ? <input type="search" value={query} placeholder="Erinnerungen durchsuchen" onInput={(event) => setQuery((event.target as HTMLInputElement).value)} aria-label="Erinnerungen durchsuchen" /> : null}
      {list.length ? <ul class="memory-list">{list.map((item) => (
        <li key={item.id} class={`memory-item ${item.pinned ? 'pinned' : ''}`}>
          {editing === item.id ? (
            <form class="memory-edit" onSubmit={(event) => { event.preventDefault(); void editMemory(item.id, editText).then(() => setEditing(null)); }}>
              <input value={editText} maxLength={400} onInput={(event) => setEditText((event.target as HTMLInputElement).value)} aria-label="Erinnerung bearbeiten" />
              <Button size="sm" type="submit" icon="check">Sichern</Button>
            </form>
          ) : <div class="memory-text"><span>{item.text}</span><small class="muted">{MEMORY_KIND_LABEL[item.kind]}{item.uses ? ` · ${item.uses}× genutzt` : ''}{item.source?.chatId ? ' · aus einem Chat' : ' · selbst hinzugefügt'}</small></div>}
          <div class="memory-actions">
            <IconButton icon={item.pinned ? 'unlock' : 'lock'} label={item.pinned ? 'Nicht mehr immer verwenden' : 'Immer verwenden (anheften)'} class={item.pinned ? 'active' : ''} onClick={() => void togglePin(item.id)} />
            <IconButton icon="tool" label="Bearbeiten" onClick={() => { setEditing(item.id); setEditText(item.text); }} />
            <IconButton icon="trash" label="Vergessen" onClick={() => void forgetMemory(item.id)} />
          </div>
        </li>
      ))}</ul> : <p class="muted small">{store.items.length ? 'Keine Treffer.' : 'Noch nichts gemerkt. Erzähl im Chat etwas über dich oder schreib „Merk dir …“.'}</p>}
      {store.items.length ? <div class="sheet-actions"><Button variant="ghost" icon="trash" onClick={async () => { if (await ask('Alles vergessen?', 'Alle Erinnerungen werden gelöscht. Chats bleiben erhalten.', 'Alles vergessen', true)) await forgetAll(); }}>Alles vergessen</Button></div> : null}
      {dialog}
    </Card>
  );
}

const WORKER_ENVIRONMENTS: Array<{ id: string; icon: string; title: string; tagline: string; cost: string; steps: string[]; command?: string; note?: string }> = [
  { id: 'github', icon: 'git', title: 'GitHub Actions', tagline: 'Standard, ohne eigenen Rechner', cost: 'kostenlos', steps: ['In der Einrichtung „Cloud-Worker installieren“ tippen – fertig.', 'Mehrere Aufträge laufen parallel in eigenen Workern.'], note: 'Öffentliche Repositories haben unbegrenzte Minuten; bei privaten gelten 2 000 Minuten im Monat.' },
  { id: 'pc', icon: 'cube', title: 'Eigener PC oder Mac', tagline: 'Nutzt deine CPU/GPU, läuft solange er an ist', cost: 'kostenlos', steps: ['Konfiguration unten herunterladen.', 'Repository als ZIP von GitHub laden und entpacken, Datei daneben legen.', 'Windows: start-local-worker.bat doppelklicken. macOS/Linux: ./start-worker.sh im Terminal.'], note: 'Ideal für lokale Ollama-Modelle, Blender mit GPU oder Unreal-Builds.' },
  { id: 'docker', icon: 'layers', title: 'Docker / eigener Server', tagline: 'Rund um die Uhr, z. B. auf einem kostenlosen VPS', cost: 'kostenlos', steps: ['Konfiguration herunterladen und auf den Server kopieren.', 'Im entpackten Repository das Image bauen und starten:'], command: 'docker build -t agentix-worker -f worker/Dockerfile .\ndocker run -d --restart unless-stopped --env-file agentix-local.env agentix-worker', note: 'Kostenlose Dauer-Server gibt es z. B. bei Oracle Cloud (Always Free) – dort wird zur Identitätsprüfung eine Karte verlangt, abgebucht wird nichts. Entscheide selbst, ob du das möchtest.' },
  { id: 'hf', icon: 'cloud', title: 'Hugging Face Space', tagline: 'Kostenloser Docker-Space (2 vCPU, 16 GB RAM)', cost: 'kostenlos', steps: ['Auf huggingface.co einen neuen Space vom Typ „Docker“ anlegen (Sichtbarkeit: Private).', 'worker/Dockerfile und public/runner/agentix-runner.mjs hochladen.', 'Unter Settings → Variables and secrets jede Zeile der Konfiguration als Secret eintragen, dazu PORT=7860.'], note: 'Kostenlose Spaces schlafen nach längerer Inaktivität ein; nach dem Aufwecken arbeitet der Worker weiter.' },
];

const SECTION_TITLE: Record<SettingsSection, { title: string; lede: string }> = {
  general: { title: 'Allgemein', lede: 'Konto, Darstellung, Benachrichtigungen und deine Daten.' },
  personal: { title: 'Personalisierung', lede: 'Wie die KI mit dir spricht und was sie sich merkt.' },
  security: { title: 'Sicherheit & Tresor', lede: 'Schlüssel bleiben verschlüsselt auf deinem Gerät.' },
  limits: { title: 'Kosten & Limits', lede: 'Agentix nutzt nur kostenlose Kontingente – und schützt sie automatisch.' },
  workers: { title: 'Worker', lede: 'Wo und wie lange deine Agenten arbeiten.' },
  extensions: { title: 'Erweiterungen', lede: '' }, models: { title: 'Modelle', lede: '' }, tools: { title: 'Werkzeuge', lede: '' }, automations: { title: 'Automatisierungen', lede: '' }, resources: { title: 'Ressourcen', lede: '' }, setup: { title: 'Einrichtung', lede: '' },
};

export function SettingsView({ onLogin, section = 'general' }: { onLogin: () => void; section?: SettingsSection }) {
  const settings = effectiveSettings.value;
  const protection = settings.resourceProtection;
  const { ask, dialog } = useConfirm();
  const [newSecret, setNewSecret] = useState({ name: '', value: '' });
  const setProtection = (patch: Partial<typeof protection>) => void saveSettings({ resourceProtection: { ...protection, ...patch } });
  const setThreshold = (key: keyof typeof protection.thresholds, value: number) => setProtection({ thresholds: { ...protection.thresholds, [key]: value } });
  return (
    <div class="content">
      <PageHeader title={SECTION_TITLE[section].title}>{SECTION_TITLE[section].lede}</PageHeader>
      {section === 'personal' ? <>
      <PersonalizationCard />
      </> : null}
      {section === 'personal' ? <>
      <MemoryCard />
      </> : null}
      {section === 'general' ? <>
      <Card title="Konto">
        {user.value ? (
          <div class="row-between"><div><strong>{user.value.displayName ?? user.value.email}</strong><p class="muted small">{user.value.email} · Daten unter users/{user.value.uid.slice(0, 8)}… in Firestore</p></div><Button icon="logout" onClick={async () => { if (await ask('Abmelden?', 'Laufende Cloud-Aufträge arbeiten weiter. Lokale Kopien bleiben im Browser-Cache.', 'Abmelden')) await signOutUser(); }}>Abmelden</Button></div>
        ) : <div class="row-between"><p class="muted">Nicht angemeldet – Daten bleiben lokal auf diesem Gerät.</p><Button variant="primary" onClick={onLogin}>Anmelden</Button></div>}
        {cloud.value ? <Button variant="ghost" icon="settings" onClick={() => navigate('setup')}>Einrichtungsassistent öffnen</Button> : null}
      </Card>
      </> : null}
      {section === 'limits' ? <>
      <Card title={<span>Kostenkontrolle <Pill tone={settings.costPolicy.zeroCostMode ? 'green' : 'red'} dot>{settings.costPolicy.zeroCostMode ? 'Null-Euro-Modus' : 'Kostenpflichtig erlaubt'}</Pill></span>}>
        <dl class="kv">
          <dt>Null-Euro-Modus</dt><dd>{settings.costPolicy.zeroCostMode ? 'an' : 'aus'}</dd>
          <dt>Kostenregel</dt><dd>{settings.costPolicy.policy === 'FREE_ONLY' ? 'nur kostenlos' : settings.costPolicy.policy}</dd>
          <dt>Kostenpflichtige Dienste</dt><dd>{settings.costPolicy.paidServicesAllowed ? 'erlaubt' : 'gesperrt'}</dd>
          <dt>Automatischer bezahlter Ersatz</dt><dd>{settings.costPolicy.automaticPaidFallback ? 'erlaubt' : 'gesperrt'}</dd>
        </dl>
        <p class="muted small">Im Zero-Cost-Modus blockiert der Resource Manager jeden kostenpflichtigen Modellaufruf vor dem Netzwerkzugriff – im Browser und im Cloud-Worker. Ein automatischer kostenpflichtiger Ersatz ist nie aktiv.</p>
        <Toggle checked={settings.costPolicy.zeroCostMode} label="Zero-Cost-Modus" description="Ausschalten erlaubt kostenpflichtige Modelle nur nach ausdrücklicher Bestätigung." onChange={async (value) => {
          if (!value && !(await ask('Kostenpflichtige Dienste erlauben?', 'Dann können Modelle mit Kosten verwendet werden, wenn du sie auswählst. Automatische kostenpflichtige Ersatzmodelle bleiben ausgeschaltet.', 'Erlauben', true))) return;
          await saveSettings({ costPolicy: { ...settings.costPolicy, zeroCostMode: value, policy: value ? 'FREE_ONLY' : 'ALLOW_PAID', paidServicesAllowed: !value, automaticPaidFallback: false } });
        }} />
      </Card>
      <BudgetCard />
      </> : null}
      {section === 'limits' ? <>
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
      </> : null}
      {section === 'workers' ? <>
      <Card title="Worker-Budget">
        <p class="muted small">Begrenzt die kostenlose Rechenzeit, die Agentix pro Tag in GitHub Actions verwendet, und die Anzahl verketteter Sitzungen pro Auftrag.</p>
        <div class="grid2">
          <Field label="Max. Worker-Laufzeit pro Tag (min)"><input type="number" min={30} max={1440} value={settings.workerBudget.maxRuntimeMinPerDay} onChange={(event) => void saveSettings({ workerBudget: { ...settings.workerBudget, maxRuntimeMinPerDay: Number((event.target as HTMLInputElement).value) } })} /></Field>
          <Field label="Max. Sitzungen pro Auftrag"><input type="number" min={1} max={40} value={settings.workerBudget.maxChainLength} onChange={(event) => void saveSettings({ workerBudget: { ...settings.workerBudget, maxChainLength: Number((event.target as HTMLInputElement).value) } })} /></Field>
          <Field label="Max. Sitzungsdauer (min, ≤ 335)" hint="GitHub-Jobs enden nach 6 h; Reserve wird automatisch abgezogen."><input type="number" min={20} max={335} value={settings.workerBudget.maxSessionMin} onChange={(event) => void saveSettings({ workerBudget: { ...settings.workerBudget, maxSessionMin: Math.min(335, Number((event.target as HTMLInputElement).value)) } })} /></Field>
        </div>
      </Card>
      </> : null}
      {section === 'security' ? <>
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
      </> : null}
      {section === 'workers' ? <>
      {cloud.value ? (
        <Card title="Worker-Umgebungen">
          <p class="muted small">Standard sind kostenlose GitHub-Actions-Worker (öffentliche Repos: unbegrenzte Minuten, private: 2 000 Min./Monat; je Sitzung bis 6 h, danach übernimmt automatisch ein Nachfolger). Für noch längere Läufe kannst du zusätzlich einen eigenen Worker im Dauerbetrieb starten – er holt Aufträge selbst ab.</p>
          <label class="field"><span class="field-label">Wer übernimmt neue Aufträge?</span>
            <select value={settings.workerTarget ?? 'github'} onChange={(event) => void saveSettings({ workerTarget: (event.target as HTMLSelectElement).value as 'github' | 'own' | 'both' })} aria-label="Worker-Ziel">
              <option value="github">GitHub Actions (Standard)</option>
              <option value="both">GitHub Actions und eigener Worker – wer zuerst kommt</option>
              <option value="own">Nur eigener Worker im Dauerbetrieb</option>
            </select>
          </label>
          <div class="env-grid">
            {WORKER_ENVIRONMENTS.map((env) => (
              <details key={env.id} class="env-card">
                <summary><span class="env-icon"><Icon name={env.icon} size={17} /></span><span><strong>{env.title}</strong><small class="muted">{env.tagline}</small></span><Pill tone={env.cost === 'kostenlos' ? 'green' : 'amber'}>{env.cost}</Pill></summary>
                <ol class="steps-list small">{env.steps.map((step) => <li key={step}>{step}</li>)}</ol>
                {env.command ? <pre class="env-cmd"><code>{env.command}</code></pre> : null}
                {env.note ? <p class="muted small">{env.note}</p> : null}
              </details>
            ))}
          </div>
          <Button icon="download" onClick={async () => {
            if (!(await ask('Konfiguration herunterladen?', 'Die Datei enthält einen langlebigen Anmelde-Token für dein Konto, deinen GitHub-Token und Provider-Schlüssel. Gib sie nicht weiter und lösche sie, wenn du den lokalen Worker nicht mehr brauchst.', 'Herunterladen'))) return;
            const lines = [`AGENTIX_FIREBASE_API_KEY=${firebaseConfig.apiKey ?? ''}`, `AGENTIX_FIREBASE_PROJECT_ID=${firebaseConfig.projectId ?? ''}`, `AGENTIX_REFRESH_TOKEN=${currentRefreshToken() ?? ''}`, 'AGENTIX_WORKER_KIND=self-hosted', 'AGENTIX_DAEMON=1', ...(settings.github ? [`GITHUB_REPOSITORY=${settings.github.owner}/${settings.github.repo}`, `AGENTIX_BASE_BRANCH=${settings.github.defaultBranch}`] : []), ...(secrets.value?.GITHUB_PAT ? [`GITHUB_TOKEN=${secrets.value.GITHUB_PAT}`] : []), ...Object.entries(secrets.value ?? {}).filter(([name]) => /_API_KEY$|^HF_TOKEN$|^SEARXNG_URL$/.test(name)).map(([name, value]) => `${name}=${value}`)];
            const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([`${lines.join('\n')}\n`], { type: 'text/plain' })); link.download = 'agentix-local.env'; link.click();
          }}>Konfiguration herunterladen</Button>
          {!secrets.value ? <p class="muted small">Tresor entsperren, damit Provider-Schlüssel mit in die Datei übernommen werden.</p> : null}
        </Card>
      ) : null}
      </> : null}
      {section === 'workers' ? <>
      <Card title="Modellwechsel">
        <p class="muted small">Standard für neue Agentenaufträge, wenn ein Modell sein kostenloses Kontingent erreicht oder ausfällt. Je Auftrag änderbar.</p>
        <select value={settings.modelSwitch?.mode ?? 'auto'} aria-label="Standard-Wechselmodus" onChange={(event) => void saveSettings({ modelSwitch: { mode: (event.target as HTMLSelectElement).value as 'auto' | 'ask' | 'lock', lockedModel: null } })}>
          <option value="auto">Automatic Smart Switch – bestes geeignetes kostenloses Modell übernimmt</option>
          <option value="ask">Ask Before Switching – Vorschläge, du wählst</option>
          <option value="lock">Manual Model Lock – Modell je Auftrag festlegen</option>
        </select>
      </Card>
      </> : null}
      {section === 'general' ? <>
      <Card title="Benachrichtigungen">
        <Toggle checked={settings.notifications?.enabled ?? true} onChange={(value) => void saveSettings({ notifications: { enabled: value, system: settings.notifications?.system ?? false } })} label="Hinweise in der App" description="Wenn ein Auftrag fertig ist, scheitert oder eine Freigabe bzw. Modellauswahl braucht." />
        <Toggle checked={settings.notifications?.system ?? false} onChange={async (value) => {
          if (value) { const { requestNotificationPermission } = await import('../services/notify'); const permission = await requestNotificationPermission(); if (permission !== 'granted') { toast(permission === 'unsupported' ? 'Dieses Gerät unterstützt keine Systembenachrichtigungen (auf dem iPhone nur als Homescreen-App).' : 'Benachrichtigungen wurden nicht erlaubt.', 'error'); return; } }
          await saveSettings({ notifications: { enabled: settings.notifications?.enabled ?? true, system: value } });
        }} label="Systembenachrichtigungen" description="Zusätzlich als Mitteilung, solange die App im Hintergrund geöffnet ist. Bei vollständig geschlossener App gibt es keine Mitteilung (dafür wäre ein Push-Server nötig)." />
      </Card>
      </> : null}
      {section === 'general' ? <>
      <Card title="Darstellung">
        <div class="segmented" role="radiogroup" aria-label="Farbschema">
          {(['system', 'light', 'dark'] as const).map((theme) => <button type="button" key={theme} role="radio" aria-checked={settings.theme === theme} class={settings.theme === theme ? 'active' : ''} onClick={() => void saveSettings({ theme })}>{({ system: 'System', light: 'Hell', dark: 'Dunkel' })[theme]}</button>)}
        </div>
      </Card>
      </> : null}
      {section === 'general' ? <>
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
      </> : null}
      {dialog}
    </div>
  );
}

/** Budget für kostenpflichtige Modelle: Voreinstellungen, eigener Betrag, Verbrauch, Kosten je Auftrag. */
function BudgetCard() {
  const settings = effectiveSettings.value;
  const policy = settings.costPolicy;
  const spent = budgetDoc.value?.spentEur ?? 0;
  const limit = policy.budgetEur ?? null;
  const [custom, setCustom] = useState('');
  const paidOn = !isZeroCost(policy);
  const ratio = limit ? Math.min(1, spent / limit) : 0;
  const setLimit = (value: number | null) => void saveSettings({ costPolicy: { ...policy, budgetEur: value } });
  const byRun = Object.entries(budgetDoc.value?.byRun ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const paidModels = models.value.filter((model) => model.costClass === 'paid' && !model.stale);
  const euro = (value: number) => `${value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: value < 1 ? 4 : 2 })} €`;
  return (
    <Card title={<span>Budget für kostenpflichtige Modelle <Pill tone={!paidOn ? 'neutral' : limit && spent < limit ? 'green' : 'red'} dot>{!paidOn ? 'aus' : !limit ? 'kein Budget – gesperrt' : spent >= limit ? 'Budget erreicht' : 'aktiv'}</Pill></span>}>
      <div class="budget-hero">
        <div class="budget-amount"><strong>{euro(Math.max(0, (limit ?? 0) - spent))}</strong><span class="muted small">übrig von {limit ? euro(limit) : '–'}</span></div>
        <Meter ratio={ratio} label="Budgetverbrauch" />
        <span class="muted small">Verbraucht: {euro(spent)}{budgetDoc.value?.since ? ` seit ${new Date(budgetDoc.value.since).toLocaleDateString('de-DE')}` : ''}</span>
      </div>
      <div class="budget-presets" role="radiogroup" aria-label="Höchstbudget">
        {[1, 5, 10, 25].map((value) => <button type="button" role="radio" aria-checked={limit === value} key={value} class={`chip ${limit === value ? 'active' : ''}`} onClick={() => setLimit(value)}>{value} €</button>)}
        <form class="budget-custom" onSubmit={(event) => { event.preventDefault(); const value = Number(custom.replace(',', '.')); if (value > 0 && value <= 10_000) { setLimit(Math.round(value * 100) / 100); setCustom(''); } else toast('Bitte einen Betrag zwischen 0,01 € und 10.000 € eingeben.', 'error'); }}>
          <input inputMode="decimal" placeholder="Eigener Betrag" aria-label="Eigener Betrag in Euro" value={custom} onInput={(event) => setCustom((event.target as HTMLInputElement).value)} /><Button size="sm" type="submit">Setzen</Button>
        </form>
        {limit ? <button type="button" class="link small" onClick={() => setLimit(null)}>Budget entfernen</button> : null}
      </div>
      <ul class="small budget-rules">
        <li>{paidOn ? 'Kostenpflichtige Modelle sind erlaubt' : 'Kostenpflichtige Modelle sind aus (Zero-Cost-Modus oben)'} – sie werden nur genutzt, wenn du ein solches Modell ausdrücklich wählst, nie als automatischer Ersatz.</li>
        <li>Vor jedem Aufruf prüft Agentix die Höchstkosten; reicht das Restbudget nicht, wird nicht gesendet. Keine Aufladung, nichts wird gekauft.</li>
        <li>Kosten = vom Anbieter gemeldete Tokens × Listenpreis × Kurs {(policy.usdToEur ?? 0.92).toLocaleString('de-DE')} €/$ – eine Schätzung; maßgeblich ist die Abrechnung des Anbieters. Setze dort zusätzlich ein Limit.</li>
      </ul>
      {byRun.length ? <><h3 class="notify-h">Kosten je Auftrag</h3><dl class="kv small">{byRun.map(([runId, value]) => <><dt>{runs.value.find((run) => run.id === runId)?.title ?? runId}</dt><dd>{euro(value)}</dd></>)}</dl></> : null}
      <h3 class="notify-h">Kostenpflichtige Modelle ({paidModels.filter((model) => model.enabled).length} aktiv)</h3>
      {paidModels.length ? <p class="muted small">{paidModels.slice(0, 6).map((model) => `${model.modelId}${model.pricing?.inputPerMTok != null ? ` (${model.pricing.inputPerMTok}/${model.pricing.outputPerMTok} $ je 1 Mio. Tokens)` : ' (Preis unbekannt – gesperrt)'}`).join(' · ')}{paidModels.length > 6 ? ' …' : ''} – einzeln aktivieren unter Modelle.</p> : <p class="muted small">Noch keine. OpenAI-Schlüssel unter Einrichtung → KI-Provider → OpenAI speichern, dann „Modelle abrufen (ohne Kosten)“.</p>}
      {spent > 0 ? <Button size="sm" variant="ghost" onClick={async () => { await db.value!.set('meta/budget', { spentEur: 0, byRun: {}, since: new Date().toISOString() }); toast('Verbrauch zurückgesetzt (neuer Zeitraum).', 'success'); }}>Neuen Zeitraum beginnen</Button> : null}
    </Card>
  );
}
