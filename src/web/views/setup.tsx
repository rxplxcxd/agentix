import { isOpenAIChatModel, isOpenAIReasoning, OPENAI_PRICES_CHECKED, priceFor } from '../../core/budget';
import { ACCESS_LABEL, accessFor } from '../../core/providers/library';
import { useEffect, useState } from 'preact/hooks';
import { chat } from '../../core/providers/chat';
import { CUSTOM_TEMPLATE, PROVIDER_TEMPLATES, providerTemplate, validateCustomBaseUrl, type ProviderTemplate } from '../../core/providers/registry';
import { modelDocId, type GitHubSetup, type ProviderConfig } from '../../core/types';
import { errorMessage } from '../../core/util';
import { navigate, relTime, useNow } from '../hooks';
import { recordFromCatalog, providerCatalog } from '../services/catalog';
import { browserEndpoint } from '../services/chat';
import { currentRefreshToken, firebaseConfig } from '../services/firebase';
import { GitHub, patCreationUrl, REQUIRED_PAT_PERMISSIONS, RUNNER_PATH, WORKFLOW_FILE, workerWorkflow } from '../services/github';
import { githubClient } from '../services/runs';
import { cloud, db, effectiveSettings, models, providers, resources, saveSettings, secrets, setSecret, toast, user, workers } from '../state';
import { Icon } from '../ui/icons';
import { Button, Card, Field, PageHeader, Pill, Toggle } from '../ui/primitives';
import { VaultUnlock } from './settings';

function Step({ n, title, done, children, open, time, why }: { n: number; title: string; done: boolean | null; children: preact.ComponentChildren; open?: boolean; time?: string; why?: string }) {
  const [expanded, setExpanded] = useState(Boolean(open));
  useEffect(() => { if (open) setExpanded(true); }, [open]);
  return (
    <section class={`step ${done ? 'done' : ''} ${open ? 'current' : ''}`}>
      <button type="button" class="step-head" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
        <span class="step-n">{done ? <Icon name="check" size={15} /> : n}</span><span class="step-title"><strong>{title}</strong>{why ? <small class="muted">{why}{time ? ` · ${time}` : ''}</small> : null}</span>
        <span class="step-state">{done === null ? <Pill>optional</Pill> : done ? <Pill tone="green">erledigt</Pill> : <Pill tone="amber">offen</Pill>}</span>
        <Icon name="down" size={15} class={`ev-chev ${expanded ? 'open' : ''}`} />
      </button>
      {expanded ? <div class="step-body">{children}</div> : null}
    </section>
  );
}

const RULES_URL = `${import.meta.env.BASE_URL}firestore.rules.txt`;

function DatabaseStep() {
  const [state, setState] = useState<'unknown' | 'ok' | 'denied' | 'error'>('unknown');
  const [message, setMessage] = useState('');
  const [rules, setRules] = useState('');
  const check = async () => {
    try { await db.value!.set('meta/rulesCheck', { at: new Date().toISOString(), version: 2 }); await db.value!.get('meta/rulesCheck'); setState('ok'); setMessage('Lesen und Schreiben im eigenen Bereich funktioniert (Regeln v2 aktiv).'); }
    catch (error) { const text = errorMessage(error); setState(/permission/i.test(text) ? 'denied' : 'error'); setMessage(text); }
  };
  useEffect(() => { if (cloud.value) void check(); void fetch(RULES_URL).then((response) => (response.ok ? response.text() : '')).then(setRules).catch(() => undefined); }, [cloud.value]);
  if (!cloud.value) return <p class="muted">Zuerst anmelden.</p>;
  return (
    <div class="stack">
      <p class={`run-note ${state === 'ok' ? '' : 'error'}`}><Icon name={state === 'ok' ? 'check' : 'alert'} size={15} /> {state === 'unknown' ? 'Prüfe…' : message}</p>
      {state === 'denied' ? (
        <>
          <p>Die Firestore-Sicherheitsregeln dieses Projekts erlauben die neuen Sammlungen noch nicht. Veröffentliche einmalig die Agentix-Regeln (nur Zugriff auf den eigenen Nutzerbereich):</p>
          <ol class="steps-list"><li>Regeln kopieren</li><li><a href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/rules`} target="_blank" rel="noopener noreferrer">Firebase-Konsole → Firestore → Regeln</a> öffnen</li><li>Inhalt ersetzen und „Veröffentlichen“ tippen, dann hier erneut prüfen</li></ol>
          <div class="row-wrap"><Button icon="copy" onClick={() => void navigator.clipboard.writeText(rules).then(() => toast('Regeln kopiert.', 'success'))}>Regeln kopieren</Button><Button onClick={() => void check()}>Erneut prüfen</Button></div>
        </>
      ) : null}
    </div>
  );
}

function GitHubStep() {
  const [token, setToken] = useState(''); const [busy, setBusy] = useState(false); const [login, setLogin] = useState<string | null>(null); const [error, setError] = useState<string | null>(null);
  useEffect(() => { const client = githubClient(); if (client) void client.user().then((u) => setLogin(u.login), (err) => setError(errorMessage(err))); }, [secrets.value?.GITHUB_PAT]);
  if (!secrets.value) return <VaultUnlock />;
  return (
    <div class="stack">
      <p>Agentix steuert den Cloud-Worker über die GitHub-API. Erstelle dafür einen <strong>fein granularen Token</strong>, der nur Zugriff auf das Projekt-Repository hat:</p>
      <TokenTutorial />
      <ul class="perm-list">{REQUIRED_PAT_PERMISSIONS.map((perm) => <li key={perm.key}><code>{perm.key}</code> <Pill>{perm.level}</Pill> <span class="muted small">{perm.why}</span></li>)}</ul>
      <a class="btn btn-secondary btn-md" href={patCreationUrl()} target="_blank" rel="noopener noreferrer"><Icon name="external" size={16} /><span>Token auf GitHub erstellen</span></a>
      {login ? <p class="run-note"><Icon name="check" size={15} /> Verbunden als <strong>{login}</strong></p> : null}
      <form class="row-wrap" onSubmit={async (event) => {
        event.preventDefault(); setBusy(true); setError(null);
        try { const user = await new GitHub(token.trim()).user(); await setSecret('GITHUB_PAT', token.trim()); setLogin(user.login); setToken(''); toast(`GitHub verbunden: ${user.login}`, 'success'); }
        catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
      }}>
        <input type="password" placeholder="github_pat_…" value={token} autoComplete="off" onInput={(event) => setToken((event.target as HTMLInputElement).value)} aria-label="GitHub-Token" />
        <Button type="submit" variant="primary" loading={busy} disabled={!token.trim()}>Prüfen & speichern</Button>
      </form>
      {error ? <p class="run-note error">{error}</p> : null}
      <p class="muted small">Der Token wird nur verschlüsselt im Tresor gespeichert und nie an Agentix-Server gesendet (es gibt keine). Er läuft nach der gewählten Frist ab.</p>
    </div>
  );
}

function RepoStep() {
  const [repos, setRepos] = useState<Array<{ full_name: string; name: string; owner: { login: string }; private: boolean; default_branch: string }>>([]);
  const [selected, setSelected] = useState(''); const [newName, setNewName] = useState('agentix-workspace'); const [isPrivate, setPrivate] = useState(false); const [busy, setBusy] = useState(false);
  const setup = effectiveSettings.value.github;
  useEffect(() => { const client = githubClient(); if (client) void client.repos().then(setRepos).catch(() => undefined); }, [secrets.value?.GITHUB_PAT]);
  const client = githubClient();
  if (!client) return <p class="muted">Zuerst GitHub verbinden.</p>;
  const choose = async (fullName: string) => {
    const [owner, name] = fullName.split('/');
    const info = await client.repo(owner, name);
    if (!info.permissions?.push) { toast('Für dieses Repository fehlen Schreibrechte.', 'error'); return; }
    const next: GitHubSetup = { owner, repo: name, defaultBranch: info.default_branch, private: info.private, installedAt: setup?.owner === owner && setup.repo === name ? setup.installedAt : null, runnerSha: setup?.runnerSha ?? null, runnerVersion: setup?.runnerVersion ?? null, secrets: setup?.secrets ?? [], cron: setup?.cron ?? null, sandbox: setup?.sandbox ?? true };
    await saveSettings({ github: next });
    toast(`Projekt-Repository: ${fullName}`, 'success');
  };
  return (
    <div class="stack">
      <p>Der Worker läuft in <strong>GitHub Actions des Repositorys, an dem er arbeitet</strong>. Das entspricht den GitHub-Nutzungsbedingungen (Actions für das Softwareprojekt des Repositorys). Öffentliche Repositories: unbegrenzte kostenlose Minuten auf Standard-Runnern. Private: 2 000 Minuten/Monat im Free-Plan – ohne hinterlegte Zahlungsmethode stoppen Läufe danach, statt Kosten zu verursachen.</p>
      {setup ? <p class="run-note"><Icon name="git" size={15} /> Aktuell: <strong>{setup.owner}/{setup.repo}</strong> ({setup.private ? 'privat' : 'öffentlich'}, Branch {setup.defaultBranch})</p> : null}
      <div class="row-wrap">
        <select value={selected} onChange={(event) => setSelected((event.target as HTMLSelectElement).value)} aria-label="Repository wählen"><option value="">Repository wählen…</option>{repos.map((repo) => <option key={repo.full_name} value={repo.full_name}>{repo.full_name}{repo.private ? ' (privat)' : ''}</option>)}</select>
        <Button variant="primary" disabled={!selected} onClick={() => void choose(selected)}>Verwenden</Button>
      </div>
      <div class="divider"><span>oder neu anlegen</span></div>
      <div class="row-wrap">
        <input value={newName} onInput={(event) => setNewName((event.target as HTMLInputElement).value.replace(/[^\w.-]/g, '-'))} aria-label="Name des neuen Repositorys" />
        <label class="check"><input type="checkbox" checked={isPrivate} onChange={(event) => setPrivate((event.target as HTMLInputElement).checked)} /> privat</label>
        <Button loading={busy} onClick={async () => { setBusy(true); try { const repo = await client.createRepo(newName, isPrivate, 'Agentix-Arbeitsbereich für Cloud-Agenten'); await choose(repo.full_name); setRepos(await client.repos()); } catch (error) { toast(errorMessage(error), 'error'); } finally { setBusy(false); } }}>Anlegen</Button>
      </div>
      <p class="muted small">Das Anlegen erfordert im Token zusätzlich die Berechtigung „Administration: write“ für alle Repositories – alternativ das Repository auf github.com anlegen und oben auswählen.</p>
    </div>
  );
}

async function syncSecrets(client: GitHub, setup: GitHubSetup, names: string[]) {
  const values = secrets.value ?? {};
  const synced: string[] = [];
  for (const name of names) { if (values[name]) { await client.setSecret(setup.owner, setup.repo, name, values[name]); synced.push(name); } }
  return synced;
}

function WorkerStep() {
  const setup = effectiveSettings.value.github;
  const now = useNow(5000);
  const [log, setLog] = useState<Array<{ ok: boolean; text: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [testSince, setTestSince] = useState<number | null>(null);
  const client = githubClient();
  const repoWorker = workers.value.find((worker) => setup && worker.label.includes(`${setup.owner}/${setup.repo}`) && (!testSince || Date.parse(worker.startedAt) > testSince - 120_000));
  if (!setup || !client) return <p class="muted">Zuerst GitHub verbinden und ein Projekt-Repository wählen.</p>;
  const install = async () => {
    setBusy(true); setLog([]);
    const add = (ok: boolean, text: string) => setLog((items) => [...items, { ok, text }]);
    try {
      const refresh = currentRefreshToken();
      if (!refresh || !firebaseConfig.apiKey || !firebaseConfig.projectId) throw new Error('Firebase-Anmeldung fehlt.');
      const manifest = await (await fetch(`${import.meta.env.BASE_URL}runner/manifest.json`, { cache: 'no-store' })).json();
      const runner = new Uint8Array(await (await fetch(`${import.meta.env.BASE_URL}runner/agentix-runner.mjs`, { cache: 'no-store' })).arrayBuffer());
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', runner))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      if (digest !== manifest.sha256) throw new Error('Prüfsumme des Runner-Bundles stimmt nicht – Installation abgebrochen.');
      add(true, `Runner ${manifest.runnerVersion} geladen (${Math.round(runner.length / 1024)} KB, SHA-256 geprüft)`);
      await client.putFile(setup.owner, setup.repo, RUNNER_PATH, runner, `agentix: Runner ${manifest.runnerVersion} installieren`, setup.defaultBranch);
      add(true, `${RUNNER_PATH} geschrieben`);
      const providerSecrets = [...new Set(providers.value.map((provider) => provider.secretName).filter((name): name is string => Boolean(name) && name !== 'GITHUB_TOKEN'))];
      const searchSecrets = ['TAVILY_API_KEY', 'BRAVE_API_KEY', 'SEARXNG_URL'].filter((name) => secrets.value?.[name]);
      const allSecrets = [...new Set([...providerSecrets, ...searchSecrets])];
      await client.putFile(setup.owner, setup.repo, `.github/workflows/${WORKFLOW_FILE}`, workerWorkflow({ providerSecrets: allSecrets, cron: setup.cron, sandbox: setup.sandbox }), 'agentix: Worker-Workflow einrichten', setup.defaultBranch);
      add(true, `.github/workflows/${WORKFLOW_FILE} geschrieben`);
      await client.setSecret(setup.owner, setup.repo, 'AGENTIX_REFRESH_TOKEN', refresh);
      await client.setSecret(setup.owner, setup.repo, 'AGENTIX_FIREBASE_API_KEY', firebaseConfig.apiKey);
      await client.setSecret(setup.owner, setup.repo, 'AGENTIX_FIREBASE_PROJECT_ID', firebaseConfig.projectId);
      add(true, 'Firebase-Zugang als verschlüsselte Actions-Secrets gesetzt (Sealed Box)');
      const synced = await syncSecrets(client, setup, allSecrets);
      add(true, synced.length ? `Provider-Secrets gesetzt: ${synced.join(', ')}` : 'Noch keine Provider-Schlüssel im Tresor (Schritt 6) – bis dahin nur Open-Weights-Modelle im Runner nutzbar');
      await saveSettings({ github: { ...setup, installedAt: new Date().toISOString(), runnerSha: manifest.sha256, runnerVersion: manifest.runnerVersion, secrets: synced } });
      add(true, 'Installation gespeichert');
    } catch (error) { add(false, errorMessage(error)); }
    finally { setBusy(false); }
  };
  const test = async () => {
    try { await client.dispatch(setup.owner, setup.repo, WORKFLOW_FILE, setup.defaultBranch, { run_id: '', chain: '0' }); setTestSince(Date.now()); toast('Testlauf angefordert. Der Worker meldet sich in 30–90 Sekunden.', 'success'); }
    catch (error) { toast(errorMessage(error), 'error'); }
  };
  return (
    <div class="stack">
      <p>Agentix schreibt den Runner und den Workflow in <strong>{setup.owner}/{setup.repo}</strong> und hinterlegt die Zugangsdaten verschlüsselt als Actions-Secrets. Kein Terminal nötig.</p>
      <div class="row-wrap"><Button variant="primary" icon="cloud" loading={busy} onClick={() => void install()}>{setup.installedAt ? 'Neu installieren / aktualisieren' : 'Worker installieren'}</Button>{setup.installedAt ? <Button icon="play" onClick={() => void test()}>Testlauf starten</Button> : null}</div>
      {log.length ? <ol class="setup-log">{log.map((entry, index) => <li key={index} class={entry.ok ? 'ok' : 'error'}><Icon name={entry.ok ? 'check' : 'alert'} size={14} /> {entry.text}</li>)}</ol> : null}
      {setup.installedAt ? <p class="muted small">Installiert {relTime(setup.installedAt, now)} · Runner {setup.runnerVersion} · SHA {setup.runnerSha?.slice(0, 10)}…</p> : null}
      {testSince ? <p class={`run-note ${repoWorker ? '' : ''}`}><Icon name={repoWorker ? 'check' : 'clock'} size={15} /> {repoWorker ? `Worker hat sich gemeldet: ${repoWorker.label} (${relTime(repoWorker.heartbeatAt, now)})` : `Warte auf den Worker… (${Math.round((now - testSince) / 1000)} s)`}</p> : null}
      {repoWorker?.links.runUrl ? <a class="link small" href={repoWorker.links.runUrl} target="_blank" rel="noopener noreferrer">Lauf in GitHub Actions ansehen <Icon name="external" size={12} /></a> : null}
      <Toggle checked={setup.sandbox} onChange={(value) => void saveSettings({ github: { ...setup, sandbox: value } })} label="Werkzeuge isoliert ausführen" description="Befehle des Agenten laufen unter einem separaten Linux-Benutzer ohne Zugriff auf Secrets und .git (empfohlen). Nach Änderung neu installieren." />
    </div>
  );
}

function ProviderForm({ template, existing }: { template: ProviderTemplate; existing: ProviderConfig | null }) {
  const [key, setKey] = useState(''); const [baseUrl, setBaseUrl] = useState(template.accountParam ? (existing?.baseUrl.match(/accounts\/([a-f0-9]{32})/)?.[1] ?? '') : existing?.baseUrl ?? ''); const [label, setLabel] = useState(existing?.label ?? '');
  const [confirmed, setConfirmed] = useState(existing?.freeConfirmed ?? false); const [busy, setBusy] = useState(false); const [result, setResult] = useState<string | null>(null);
  const isCustom = template.id === 'custom';
  const [customId] = useState(() => `custom_${Math.random().toString(36).slice(2, 8)}`);
  const providerId = existing?.id ?? (isCustom ? customId : template.id);
  const secretName = template.id === 'github-models' ? null : isCustom ? `CUSTOM_${providerId.slice(7).toUpperCase()}_API_KEY` : template.runnerSecret;
  const hasKey = template.id === 'github-models' ? Boolean(secrets.value?.GITHUB_PAT) : Boolean(secretName && secrets.value?.[secretName]);
  const save = async () => {
    setBusy(true); setResult(null);
    try {
      if (template.accountParam && !new RegExp(template.accountParam.pattern).test(baseUrl.trim())) throw new Error(`${template.accountParam.label} fehlt oder ist ungültig. ${template.accountParam.help}`);
      const url = isCustom ? validateCustomBaseUrl(baseUrl) : template.accountParam ? template.baseUrl.replace('{account}', baseUrl.trim()) : '';
      if (key.trim() && secretName) await setSecret(secretName, key.trim());
      const now = new Date().toISOString();
      const config: ProviderConfig = { id: providerId, templateId: isCustom ? 'custom' : template.id, label: isCustom ? label || 'Eigener Endpunkt' : template.label, baseUrl: url, enabled: true, freeConfirmed: template.defaultCostClass === 'paid' ? false : confirmed, secretName: template.id === 'github-models' ? 'GITHUB_TOKEN' : secretName, hasBrowserSecret: hasKey || Boolean(key.trim()), lastTest: existing?.lastTest, createdAt: existing?.createdAt ?? now, updatedAt: now };
      await db.value!.set(`providers/${providerId}`, config as unknown as Record<string, unknown>);
      const setup = effectiveSettings.value.github; const client = githubClient();
      if (key.trim() && secretName && setup?.installedAt && client) { await client.setSecret(setup.owner, setup.repo, secretName, key.trim()); if (!setup.secrets.includes(secretName)) { await saveSettings({ github: { ...setup, secrets: [...setup.secrets, secretName] } }); setResult('Gespeichert. Neuer Schlüssel: bitte unter „Cloud-Worker“ einmal neu installieren, damit der Workflow ihn übergibt.'); } else setResult('Gespeichert und als GitHub-Secret aktualisiert.'); }
      else setResult('Gespeichert.');
      setKey('');
    } catch (error) { setResult(errorMessage(error)); } finally { setBusy(false); }
  };
  const test = async () => {
    const config = providers.value.find((item) => item.id === providerId);
    if (!config) { setResult('Zuerst speichern.'); return; }
    setBusy(true);
    if (template.defaultCostClass === 'paid' && template.id !== 'openrouter' && template.id !== 'zai') {
      // Kostenpflichtig: nur die Modellliste abrufen (kostet keine Tokens), KEIN Testaufruf. Modelle starten deaktiviert.
      try {
        const listed = (await providerCatalog(config)).filter((entry) => template.id !== 'openai' || isOpenAIChatModel(entry.modelId));
        const records = listed.slice(0, 60).map((entry) => ({ ...recordFromCatalog({ ...entry, capabilities: template.id === 'openai' ? ['chat', 'tools', 'json', 'streaming', ...(/^(gpt-4o|gpt-4\.1|gpt-5|o3|o4)/.test(entry.modelId) ? ['vision' as const] : []), ...(isOpenAIReasoning(entry.modelId) ? ['reasoning' as const] : [])] : entry.capabilities }, providerId), enabled: false, costClass: 'paid' as const, pricing: { ...(priceFor(template.id, entry.modelId, entry.pricing) ?? { inputPerMTok: null, outputPerMTok: null }), source: entry.pricing ? 'Anbieter' : `Agentix-Preisliste (${OPENAI_PRICES_CHECKED})` } }));
        await db.value!.batch(records.map((record) => ({ type: 'set' as const, path: `models/${modelDocId(record.id)}`, data: record as unknown as Record<string, unknown> })));
        setResult(`${records.length} Modelle abgerufen und deaktiviert registriert. Unter Einstellungen → Budget ein Limit festlegen und einzelne Modelle im Modell-Hub aktivieren. Es wurde kein kostenpflichtiger Aufruf ausgeführt.`);
      } catch (error) { setResult(`Modellliste nicht abrufbar: ${errorMessage(error)}`); } finally { setBusy(false); }
      return;
    }
    try {
      const listed = await providerCatalog(config);
      const candidates = listed.filter((entry) => entry.costClass !== 'paid');
      const modelId = template.id === 'openrouter' ? (candidates.find((entry) => entry.modelId === 'openrouter/free') ?? candidates[0])?.modelId : candidates.find((entry) => template.suggestedModels.includes(entry.modelId))?.modelId ?? candidates[0]?.modelId;
      if (!modelId) throw new Error('Keine kostenlosen Modelle gefunden.');
      const started = Date.now();
      const response = await resources.guard({ providerId, model: modelId, estimate: { inputTokens: 30, outputTokens: 10 }, purpose: 'test', holder: 'setup' }, () => chat(browserEndpoint(config), { model: modelId, messages: [{ role: 'user', content: 'Antworte nur mit: OK' }], maxTokens: 10 }));
      const lastTest = { at: new Date().toISOString(), ok: true, message: `${modelId}: „${response.text.trim().slice(0, 40)}“ in ${Date.now() - started} ms`, model: modelId };
      await db.value!.update(`providers/${providerId}`, { lastTest });
      const records = candidates.slice(0, template.id === 'openrouter' ? 80 : 120).map((entry) => recordFromCatalog(entry, providerId));
      await db.value!.batch(records.map((record) => ({ type: 'set' as const, path: `models/${modelDocId(record.id)}`, data: record as unknown as Record<string, unknown> })));
      setResult(`Test erfolgreich: ${lastTest.message}. ${records.length} kostenlose Modelle registriert.`);
    } catch (error) {
      const message = errorMessage(error);
      await db.value!.update(`providers/${providerId}`, { lastTest: { at: new Date().toISOString(), ok: false, message } }).catch(() => undefined);
      setResult(/Netzwerk|fetch|CORS/i.test(message) ? `Direkter Browser-Test nicht möglich (${message}). Der Cloud-Worker testet den Anbieter beim ersten Lauf.` : `Test fehlgeschlagen: ${message}`);
    } finally { setBusy(false); }
  };
  return (
    <div class="provider-form">
      <p class="muted small">{template.freeTierSummary}</p>
      {(() => { const info = accessFor(template.id); return info ? <dl class="kv small provider-access"><dt>Zugang</dt><dd>{ACCESS_LABEL[info.access]}</dd><dt>Kreditkarte</dt><dd>{({ yes: 'erforderlich', no: 'nicht erforderlich', unclear: 'unklar' })[info.creditCard]}</dd><dt>Kommerzielle Nutzung</dt><dd>{({ yes: 'erlaubt', no: 'nicht erlaubt', unclear: 'unklar – Bedingungen prüfen' })[info.commercial]}</dd><dt>Geprüft</dt><dd>{new Date(info.checkedAt).toLocaleDateString('de-DE')} · {info.confidence === 'official' ? 'offizielle Angaben' : info.confidence === 'conflicting' ? 'Quellen widersprechen sich' : 'nur Drittquellen'}</dd>{info.note ? <><dt>Hinweis</dt><dd>{info.note}</dd></> : null}</dl> : null; })()}
      {template.limits.length ? <ul class="small">{template.limits.map((limit, index) => <li key={index}>{limit.value.toLocaleString('de-DE')} {({ requests: 'Anfragen', 'input-tokens-per-request': 'Input-Tokens', 'output-tokens-per-request': 'Output-Tokens', tokens: 'Tokens' })[limit.metric]} / {({ minute: 'Minute', day: 'Tag', month: 'Monat', request: 'Anfrage' })[limit.window]}{limit.tier ? ` (Stufe ${limit.tier})` : ''}{limit.note ? ` · ${limit.note}` : ''}</li>)}</ul> : <p class="small muted">Limits: unbekannt (nicht öffentlich dokumentiert) – Agentix misst den eigenen Verbrauch und liest Rate-Limit-Header.</p>}
      {template.sources.length ? <p class="small">Quelle: {template.sources.map((source) => <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer">{source.label}</a>)} {template.limitsVerifiedAt ? `(Stand ${template.limitsVerifiedAt})` : ''}</p> : null}
      {isCustom ? <><Field label="Name"><input value={label} onInput={(event) => setLabel((event.target as HTMLInputElement).value)} /></Field><Field label="HTTPS-Basis-URL (OpenAI-kompatibel)"><input value={baseUrl} placeholder="https://api.example.com/v1" onInput={(event) => setBaseUrl((event.target as HTMLInputElement).value)} /></Field></> : null}
      {template.accountParam ? <Field label={template.accountParam.label} hint={template.accountParam.help}><input value={baseUrl} placeholder={template.accountParam.placeholder} onInput={(event) => setBaseUrl((event.target as HTMLInputElement).value)} /></Field> : null}
      {template.evidence && template.evidence !== 'official' ? <p class="run-note"><Icon name="info" size={14} /> {template.evidence === 'conflicting' ? 'Die öffentlichen Angaben zum kostenlosen Zugang widersprechen sich.' : 'Limits nur aus Drittquellen bekannt – Agentix misst die echten Werte bei der Nutzung.'}</p> : null}
      {template.id !== 'github-models' && template.keyRequired ? (
        <Field label={template.keyLabel} hint={template.keyUrl ? <a href={template.keyUrl} target="_blank" rel="noopener noreferrer">Schlüssel beim Anbieter erstellen ↗</a> : undefined}>
          <input type="password" autoComplete="off" placeholder={hasKey ? 'gespeichert – zum Ersetzen neu eingeben' : 'Schlüssel einfügen'} value={key} onInput={(event) => setKey((event.target as HTMLInputElement).value)} />
        </Field>
      ) : null}
      {template.defaultCostClass === 'paid' ? <p class="run-note error"><Icon name="shield" size={14} /> Kostenpflichtig – gesperrt, bis du unter Einstellungen → Budget kostenpflichtige Modelle erlaubst und ein Höchstbudget festlegst. Nie automatischer Ersatz, keine Aufladung.</p> : template.freeRequiresConfirmation ? (
        <label class="check confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed((event.target as HTMLInputElement).checked)} /> Ich bestätige: Bei {template.label} ist <strong>keine Zahlungsmethode hinterlegt bzw. kein Paid-Opt-in aktiv</strong>. Überschreitungen führen dann zu einer Ablehnung (429) statt zu Kosten.</label>
      ) : null}
      <div class="row-wrap"><Button variant="primary" loading={busy} onClick={() => void save()}>Speichern</Button><Button loading={busy} onClick={() => void test()} disabled={!existing}>{template.defaultCostClass === 'paid' && template.id !== 'openrouter' && template.id !== 'zai' ? 'Modelle abrufen (ohne Kosten)' : 'Testen & Modelle registrieren'}</Button></div>
      {existing?.lastTest ? <p class={`small ${existing.lastTest.ok ? '' : 'text-red'}`}>Letzter Test {relTime(existing.lastTest.at)}: {existing.lastTest.message}</p> : null}
      {result ? <p class="run-note">{result}</p> : null}
    </div>
  );
}

export function ProvidersStep() {
  const [open, setOpen] = useState<string | null>(null);
  if (!secrets.value) return <VaultUnlock />;
  const templates = [...PROVIDER_TEMPLATES.filter((template) => !['ollama-local', 'ollama-runner'].includes(template.id) && !template.retired), CUSTOM_TEMPLATE];
  return (
    <div class="provider-list">
      {templates.map((template) => {
        const existing = providers.value.find((provider) => provider.templateId === template.id || (template.id === 'custom' && provider.templateId === 'custom' && open === `custom:${provider.id}`)) ?? null;
        const count = models.value.filter((model) => model.providerId === existing?.id).length;
        return (
          <div key={template.id} class={`provider-item ${existing ? 'configured' : ''}`}>
            <button type="button" class="provider-head" onClick={() => setOpen(open === template.id ? null : template.id)} aria-expanded={open === template.id}>
              <strong>{template.label}</strong>
              <span>{(() => { const info = accessFor(template.id); return info ? <><Pill tone={info.access === 'paid' || info.access === 'retired' ? 'red' : info.access === 'trial-credits' ? 'amber' : 'green'}>{ACCESS_LABEL[info.access]}</Pill>{info.creditCard === 'yes' ? <Pill tone="red">Kreditkarte</Pill> : info.creditCard === 'unclear' ? <Pill tone="amber">Karte unklar</Pill> : null}{info.confidence !== 'official' ? <Pill tone="amber">{info.confidence === 'conflicting' ? 'Angaben widersprüchlich' : 'nur Drittquellen'}</Pill> : null}</> : template.defaultCostClass === 'paid' ? <Pill tone="red">kostenpflichtig</Pill> : <Pill tone="green">Free-Tier</Pill>; })()}{existing ? <Pill tone={existing.freeConfirmed || template.id === 'openrouter' ? 'blue' : 'amber'} dot>{existing.freeConfirmed || template.id === 'openrouter' ? 'aktiv' : 'Bestätigung fehlt'}</Pill> : null}{count ? <Pill>{count} Modelle</Pill> : null}</span>
              <Icon name="down" size={15} class={`ev-chev ${open === template.id ? 'open' : ''}`} />
            </button>
            {open === template.id ? <ProviderForm template={template} existing={existing} /> : null}
          </div>
        );
      })}
      <p class="muted small">Ohne Schlüssel: Open-Weights-Modelle (GGUF) im Model Hub für den Cloud-Runner registrieren (Ollama auf der CPU des Workers, langsam, aber ohne Kontingent). GitHub Models wurde am 30.07.2026 von GitHub eingestellt und wird daher nicht mehr angeboten.</p>
    </div>
  );
}

function SearchStep() {
  const [values, setValues] = useState({ TAVILY_API_KEY: '', BRAVE_API_KEY: '', SEARXNG_URL: '' });
  if (!secrets.value) return <VaultUnlock />;
  return (
    <div class="stack">
      <p>Deep Research nutzt ohne Schlüssel die Wikipedia-API. Für eine allgemeine Websuche kannst du optional einen kostenlosen Such-API-Schlüssel hinterlegen (Tavily: Free-Kontingent ohne Karte laut Anbieter; Brave: Bedingungen prüfen) oder eine eigene SearXNG-Instanz angeben.</p>
      {(['TAVILY_API_KEY', 'BRAVE_API_KEY', 'SEARXNG_URL'] as const).map((name) => (
        <Field key={name} label={name} hint={secrets.value?.[name] ? 'gespeichert' : undefined}><input type={name === 'SEARXNG_URL' ? 'url' : 'password'} value={values[name]} onInput={(event) => setValues({ ...values, [name]: (event.target as HTMLInputElement).value })} /></Field>
      ))}
      <Button onClick={async () => { for (const [name, value] of Object.entries(values)) if (value.trim()) await setSecret(name, value.trim()); toast('Gespeichert. Worker neu installieren, damit er die Schlüssel erhält.', 'success'); setValues({ TAVILY_API_KEY: '', BRAVE_API_KEY: '', SEARXNG_URL: '' }); }}>Speichern</Button>
    </div>
  );
}

/** Animierte Übersicht: welche Bausteine schon stehen, und wie sie zusammenspielen. */
function SetupHero({ steps }: { steps: boolean[] }) {
  const done = steps.filter(Boolean).length;
  const ratio = done / steps.length;
  const nodes: Array<[string, string, boolean]> = [['user', 'Konto', steps[0]], ['lock', 'Tresor', steps[1]], ['git', 'GitHub', steps[2] && steps[3]], ['cloud', 'Worker', steps[4]], ['brain', 'Modelle', steps[5]]];
  return (
    <div class="setup-hero">
      <div class="setup-ring" style={{ '--p': ratio } as Record<string, number>} aria-label={`${done} von ${steps.length} Schritten erledigt`}><svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="19" /><circle class="ring-fill" cx="22" cy="22" r="19" pathLength={1} /></svg><strong>{done}/{steps.length}</strong></div>
      <div class="setup-pipe">{nodes.map(([icon, label, ok], index) => (
        <div key={label} class={`pipe-node ${ok ? 'ok' : ''}`} style={{ '--i': index } as Record<string, number>}>
          <span class="pipe-icon"><Icon name={ok ? 'check' : icon} size={16} /></span><small>{label}</small>
          {index < nodes.length - 1 ? <span class={`pipe-link ${ok ? 'ok' : ''}`}><b /></span> : null}
        </div>
      ))}</div>
      <p class="muted small">{done === steps.length ? 'Fertig – deine Agenten können loslegen.' : 'Jeder Schritt prüft sich selbst. Du kannst jederzeit unterbrechen und später weitermachen.'}</p>
    </div>
  );
}

/** Animierte Kurzanleitung: so entsteht der GitHub-Token (Klickfolge auf github.com). */
function TokenTutorial() {
  const steps = ['Token auf GitHub erstellen öffnen', 'Name eingeben, Ablauf wählen', 'Repository auswählen: nur dein Projekt', 'Berechtigungen wie unten setzen', '„Generate token“ tippen und kopieren', 'Hier einfügen und prüfen'];
  const [active, setActive] = useState(0);
  useEffect(() => { const timer = setInterval(() => setActive((value) => (value + 1) % steps.length), 2200); return () => clearInterval(timer); }, []);
  return (
    <div class="tutorial" aria-label="So erstellst du den Zugangsschlüssel">
      <div class="tut-screen" aria-hidden="true">
        <div class="tut-bar"><i /><i /><i /><span>github.com/settings/personal-access-tokens</span></div>
        <div class="tut-body">
          <span class={`tut-field ${active >= 1 ? 'filled' : ''}`}>{active >= 1 ? 'agentix-worker · 90 Tage' : ''}</span>
          <span class={`tut-field ${active >= 2 ? 'filled' : ''}`}>{active >= 2 ? 'Only select repositories → agentix-workspace' : ''}</span>
          <span class={`tut-field ${active >= 3 ? 'filled' : ''}`}>{active >= 3 ? 'Actions · Contents · Secrets · Workflows' : ''}</span>
          <span class={`tut-button ${active === 4 ? 'press' : ''} ${active >= 5 ? 'done' : ''}`}>{active >= 5 ? 'github_pat_••••••' : 'Generate token'}</span>
          <span class="tut-pointer" style={{ '--row': Math.min(active, 4) } as Record<string, number>} />
        </div>
      </div>
      <ol class="tut-steps">{steps.map((label, index) => <li key={label} class={index === active ? 'active' : index < active ? 'past' : ''}><span>{index + 1}</span>{label}</li>)}</ol>
    </div>
  );
}

export function SetupView({ onLogin }: { onLogin: () => void }) {
  const setup = effectiveSettings.value.github;
  const usable = providers.value.filter((provider) => provider.enabled && (provider.freeConfirmed || provider.templateId === 'openrouter') && providerTemplate(provider.templateId)?.defaultCostClass !== 'paid');
  const steps = [cloud.value, Boolean(secrets.value) || Boolean(setup?.installedAt), Boolean(secrets.value?.GITHUB_PAT) || Boolean(setup?.installedAt), Boolean(setup), Boolean(setup?.installedAt), usable.length > 0];
  const done = steps.filter(Boolean).length;
  const firstOpen = steps.findIndex((value) => !value);
  return (
    <div class="content narrow">
      <PageHeader eyebrow={`${done}/${steps.length} erledigt`} title="Einrichtung">Einmal einrichten, alles im Browser.</PageHeader>
      <SetupHero steps={steps} />
      <Step n={1} title="Konto & Cloud-Datenbank" why="Speichert Chats und Aufträge geräteübergreifend" time="1 Min." done={steps[0]} open={firstOpen === 0}>
        {user.value ? <><p class="run-note"><Icon name="check" size={15} /> Angemeldet als {user.value.email ?? user.value.uid}</p><DatabaseStep /></> : <div class="stack"><p>Firebase (Spark-Tarif, kostenlos, ohne Karte) speichert Aufträge, Ereignisse und Checkpoints dauerhaft.</p><Button variant="primary" onClick={onLogin}>Anmelden</Button></div>}
      </Step>
      <Step n={2} title="Schlüsseltresor" why="Verschlüsselt deine Schlüssel auf diesem Gerät" time="1 Min." done={steps[1]} open={firstOpen === 1}><VaultUnlock /></Step>
      <Step n={3} title="GitHub verbinden" why="Dort laufen deine kostenlosen Worker" time="3 Min." done={steps[2]} open={firstOpen === 2}><GitHubStep /></Step>
      <Step n={4} title="Projekt-Repository" why="Arbeitsplatz der Agenten" time="1 Min." done={steps[3]} open={firstOpen === 3}><RepoStep /></Step>
      <Step n={5} title="Cloud-Worker installieren & testen" why="Ein Tipp – Agentix richtet alles ein" time="2 Min." done={steps[4]} open={firstOpen === 4}><WorkerStep /></Step>
      <Step n={6} title="KI-Provider (kostenlos)" why="Kostenlose Modelle für Chat und Agenten" time="2 Min." done={steps[5]} open={firstOpen === 5}><ProvidersStep /></Step>
      <Step n={7} title="Websuche für Deep Research" why="Optional: bessere Recherche" done={null}><SearchStep /></Step>
      <Card title="Bereit">
        <p class="muted">{done === steps.length ? 'Alles eingerichtet. Starte im Chat einen Agentenauftrag – der Worker arbeitet in GitHub Actions und meldet jede Aktion live.' : 'Noch nicht alle Schritte erledigt. Direkter Chat funktioniert bereits mit einem kostenlosen Provider und entsperrtem Tresor.'}</p>
        <Button variant="primary" icon="chat" onClick={() => navigate('chat')}>Zum Chat</Button>
      </Card>
    </div>
  );
}
