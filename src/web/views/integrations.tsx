import { IntegrationLogo } from '../ui/integrationLogo';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { CATALOG_BY_ID, CATEGORY_LABEL, INTEGRATION_CATALOG, SUPPORT_LABEL, VERIFICATION_LABEL } from '../../core/integrations/catalog';
import { DECISION_LABEL, evaluateIntegrationCost, importMcpConfig, LEVEL_LABEL, requiredSecrets } from '../../core/integrations/policy';
import { STATUS_LABEL, type InstalledIntegration, type IntegrationCategory, type IntegrationManifest, type IntegrationStatus, type McpTransport, PERMISSION_LEVELS, type PermissionDecision } from '../../core/integrations/types';
import { errorMessage, formatNumber } from '../../core/util';
import { navigate, relTime, route, useNow } from '../hooks';
import { addCustomServer, addFromRegistry, adoptSecrets, installIntegration, manifestOf, saveIntegrationSecret, searchMcpRegistry, secretValue, setPolicy, setupSteps, startOAuth, testInBrowser, testInWorker, uninstallIntegration, updateIntegration, type RegistryEntry, type SetupStep } from '../services/integrations';
import { cloud, composerPreset, effectiveSettings, integrations, secrets, toast, workers } from '../state';
import { loadRepos, repoList } from '../services/repos';
import { RepoPicker } from './repoPicker';
import { Icon } from '../ui/icons';
import { Button, Card, Empty, Field, PageHeader, Pill, Sheet, Tabs, Toggle, useConfirm } from '../ui/primitives';

type Tab = 'discover' | 'installed' | 'registry' | 'custom';
const KIND_LABEL = { mcp: 'MCP', api: 'API', native: 'Integriert' } as const;
const STATUS_TONE: Record<IntegrationStatus, 'neutral' | 'green' | 'amber' | 'red' | 'blue'> = { 'not-installed': 'neutral', 'needs-configuration': 'amber', connecting: 'blue', connected: 'green', degraded: 'amber', 'rate-limited': 'amber', offline: 'red', error: 'red' };

function costLabel(manifest: IntegrationManifest): { tone: 'green' | 'amber' | 'red' | 'neutral'; text: string } {
  const { software, service } = manifest.cost;
  if (software === 'paid' || service === 'paid') return { tone: 'red', text: 'kostenpflichtig' };
  if (service === 'free' && software === 'free') return { tone: 'green', text: 'kostenlos' };
  if (service === 'free-tier') return { tone: 'green', text: 'kostenloses Kontingent' };
  return { tone: 'neutral', text: 'Kosten UNKNOWN' };
}

function VerificationPill({ manifest }: { manifest: IntegrationManifest }) {
  const tone = manifest.verification === 'official' ? 'blue' : manifest.verification === 'verified' ? 'green' : manifest.verification === 'custom' ? 'violet' : 'neutral';
  return <Pill tone={tone}>{VERIFICATION_LABEL[manifest.verification]}</Pill>;
}

function IntegrationCard({ manifest, installed, onOpen }: { manifest: IntegrationManifest; installed: InstalledIntegration | null; onOpen: () => void }) {
  const cost = costLabel(manifest);
  return (
    <button type="button" class="int-card" onClick={onOpen}>
      <div class="int-card-top"><IntegrationLogo manifest={manifest} /><div class="int-card-title"><strong class="clamp1">{manifest.name}</strong><small class="muted clamp1">{manifest.publisher}</small></div>{installed ? <Pill tone={STATUS_TONE[installed.status]} dot>{STATUS_LABEL[installed.status]}</Pill> : null}</div>
      <p class="clamp2 small">{manifest.description}</p>
      <div class="tag-row"><VerificationPill manifest={manifest} /><Pill>{KIND_LABEL[manifest.kind]}</Pill><Pill tone={cost.tone}>{cost.text}</Pill>{manifest.support !== 'ready' ? <Pill tone="amber">{SUPPORT_LABEL[manifest.support]}</Pill> : null}</div>
      {installed ? (() => { const steps = setupSteps(installed, evaluateIntegrationCost(effectiveSettings.value.costPolicy, manifest, installed.freeConfirmed).allowed, null, Boolean(effectiveSettings.value.github?.installedAt)); const done = steps.filter((step) => step.state === 'ok' || step.state === 'skip').length; return <div class="int-progress"><i><b style={{ width: `${(done / steps.length) * 100}%` }} /></i>{done}/{steps.length} eingerichtet</div>; })() : null}
    </button>
  );
}

function Facts({ rows }: { rows: Array<[string, preact.ComponentChildren]> }) {
  return <dl class="facts">{rows.filter(([, value]) => value != null && value !== '').map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function transportText(transport: McpTransport | null) {
  if (!transport) return null;
  if (transport.type === 'stdio') return `stdio · ${transport.package ? `${transport.package.registry} ${transport.package.name}@${transport.package.version}` : `${transport.command} ${transport.args.join(' ')}`.slice(0, 120)}`;
  return `${transport.type === 'sse' ? 'HTTP+SSE (veraltet)' : 'Streamable HTTP'} · ${transport.url}`;
}

function SecretInput({ item, name, label }: { item: InstalledIntegration; name: string; label: string }) {
  const [value, setValue] = useState(''); const [busy, setBusy] = useState(false);
  const stored = Boolean(secretValue(item, name)) || (!secrets.value && Boolean(item.browserSecrets?.includes(name)));
  return (
    <form class="row-wrap secret-row" onSubmit={async (event) => { event.preventDefault(); if (!value.trim()) return; setBusy(true); try { await saveIntegrationSecret(item, name, value.trim()); setValue(''); toast(`${name} verschlüsselt gespeichert.`, 'success'); } catch (error) { toast(errorMessage(error), 'error'); } finally { setBusy(false); } }}>
      <label class="grow"><span class="field-label">{label} {stored ? <Pill tone="green">hinterlegt</Pill> : <Pill tone="amber">fehlt</Pill>}</span><input type="password" autoComplete="off" value={value} placeholder={stored ? '•••••• (neu setzen)' : name} onInput={(event) => setValue((event.target as HTMLInputElement).value)} aria-label={label} /></label>
      <Button type="submit" size="sm" loading={busy} disabled={!value.trim() || !secrets.value}>Speichern</Button>
    </form>
  );
}

const STEP_ICON: Record<SetupStep['state'], string> = { ok: 'check', missing: 'alert', error: 'close', pending: 'clock', skip: 'info' };

/** Visuelle Einrichtungs-Checkliste: was ist erledigt, was fehlt, und der passende nächste Schritt. */
function SetupChecklist({ steps, onAction, busy }: { steps: SetupStep[]; onAction: (step: SetupStep) => void; busy: string | null }) {
  const done = steps.filter((step) => step.state === 'ok' || step.state === 'skip').length;
  const next = steps.find((step) => step.state !== 'ok' && step.state !== 'skip');
  return (
    <div class="setup-check" aria-label="Einrichtungsstand">
      <div class="setup-progress"><div class="setup-ring" style={{ '--p': `${Math.round((done / steps.length) * 100)}` } as never}><span>{done}/{steps.length}</span></div><div><strong>{next ? `Nächster Schritt: ${next.label}` : 'Einsatzbereit'}</strong><p class="small muted">{next ? next.detail : 'Alle Schritte erledigt – Agenten können die Integration nutzen.'}</p></div></div>
      <ol class="setup-steps">{steps.map((step) => (
        <li key={step.id} class={`step-${step.state}`}>
          <span class="step-dot"><Icon name={STEP_ICON[step.state]} size={12} /></span>
          <div class="grow"><strong>{step.label}</strong><p class="small muted">{step.detail}</p></div>
          {step.action && step.action !== 'config' && step.action !== 'secret' ? <Button size="sm" variant={step === next ? 'primary' : 'secondary'} loading={busy === step.action} onClick={() => onAction(step)}>{{ 'confirm-cost': 'Bestätigen', adopt: 'Übernehmen', oauth: 'Anmelden', test: 'Testen', unlock: 'Entsperren' }[step.action]}</Button> : null}
        </li>
      ))}</ol>
    </div>
  );
}

function InstalledPanel({ item }: { item: InstalledIntegration }) {
  const manifest = manifestOf(item);
  const now = useNow(5000);
  const [busy, setBusy] = useState<string | null>(null);
  const [config, setConfig] = useState<Record<string, string>>(item.config ?? {});
  const { ask, dialog } = useConfirm();
  const cost = evaluateIntegrationCost(effectiveSettings.value.costPolicy, manifest, item.freeConfirmed);
  const run = async (label: string, fn: () => Promise<{ ok: boolean; message: string } | void>) => { setBusy(label); try { const result = await fn(); if (result) toast(result.message, result.ok ? 'success' : 'error'); } catch (error) { toast(errorMessage(error), 'error'); } finally { setBusy(null); } };
  const http = [manifest.transport, ...(manifest.alternatives ?? [])].some((transport) => transport && transport.type !== 'stdio');
  const secretsNeeded = requiredSecrets(manifest);
  const steps = setupSteps(item, cost.allowed, cost.reason, Boolean(effectiveSettings.value.github?.installedAt));
  const onStep = (step: SetupStep) => {
    if (step.action === 'confirm-cost') void updateIntegration(item.id, { freeConfirmed: true });
    else if (step.action === 'adopt') void run('adopt', async () => { const names = await adoptSecrets(item); return { ok: names.length > 0, message: names.length ? `Übernommen: ${names.join(', ')}` : 'Nichts zu übernehmen.' }; });
    else if (step.action === 'oauth') void run('oauth', async () => { await startOAuth(item); });
    else if (step.action === 'test') void run('test', () => (http ? testInBrowser(item) : testInWorker(item)));
    else if (step.action === 'unlock') toast('Oben rechts auf das Schloss tippen und den Tresor entsperren.', 'info');
  };
  return (
    <div class="stack">
      <SetupChecklist steps={steps} onAction={onStep} busy={busy} />
      <div class="int-status"><Pill tone={STATUS_TONE[item.status]} dot>{STATUS_LABEL[item.status]}</Pill>{item.statusDetail ? <span class="muted small">{item.statusDetail}</span> : null}</div>
      {item.lastTest ? <div class={`run-note ${item.lastTest.ok ? '' : 'error'}`}><Icon name={item.lastTest.ok ? 'check' : 'alert'} size={14} /> Letzter Test ({item.lastTest.where === 'browser' ? 'Browser' : 'Cloud-Worker'}, {relTime(item.lastTest.at, now)}): {item.lastTest.message}</div> : null}
      {cost.requiresConfirmation && manifest.cost.service !== 'paid' && manifest.cost.software !== 'paid' ? <Toggle checked={item.freeConfirmed} onChange={(value) => void updateIntegration(item.id, { freeConfirmed: value })} label="Kostenlose Nutzung bestätigt" description={`Ich nutze ${manifest.name} ohne hinterlegte Zahlungsmethode bzw. im kostenlosen Kontingent. ${manifest.cost.notes}`} /> : null}
      <Toggle checked={item.enabled} onChange={(value) => void updateIntegration(item.id, { enabled: value })} label="Aktiv" description="Nur aktive Integrationen stellt der Supervisor den Agenten bereit." />
      {manifest.config.length ? (
        <Card title="Konfiguration">
          <form class="stack" onSubmit={(event) => { event.preventDefault(); void run('config', async () => { for (const field of manifest.config) if (field.pattern && config[field.key] && !new RegExp(field.pattern).test(config[field.key])) throw new Error(`${field.label}: ungültiges Format.`); await updateIntegration(item.id, { config }); return { ok: true, message: 'Konfiguration gespeichert.' }; }); }}>
            {manifest.config.map((field) => <Field key={field.key} label={`${field.label}${field.required ? ' *' : ''}`}><input value={config[field.key] ?? ''} placeholder={field.placeholder} onInput={(event) => setConfig({ ...config, [field.key]: (event.target as HTMLInputElement).value })} /></Field>)}
            <Button type="submit" size="sm" loading={busy === 'config'}>Konfiguration speichern</Button>
          </form>
        </Card>
      ) : null}
      {secretsNeeded.length || manifest.auth.type === 'oauth' ? (
        <Card title="Zugang">
          {!secrets.value ? <p class="run-note"><Icon name="lock" size={14} /> Tresor entsperren, um Schlüssel zu speichern. Sie werden verschlüsselt abgelegt und nur als verschlüsseltes GitHub-Secret an den Worker übertragen.</p> : null}
          {secretsNeeded.map((name) => <SecretInput key={name} item={item} name={name} label={manifest.env.find((env) => env.name === name)?.description ?? (manifest.auth.type !== 'none' && manifest.auth.type !== 'oauth' && 'label' in manifest.auth ? manifest.auth.label : name)} />)}
          {manifest.auth.type !== 'none' && manifest.auth.type !== 'oauth' && manifest.auth.signupUrl ? <a class="link small" href={manifest.auth.signupUrl} target="_blank" rel="noopener noreferrer">Zugang beim Anbieter erstellen <Icon name="external" size={12} /></a> : null}
          {manifest.auth.type === 'oauth' ? <div class="row-wrap"><Button icon="key" loading={busy === 'oauth'} disabled={!secrets.value} onClick={() => void run('oauth', async () => { await startOAuth(item); })}>{item.browserSecrets?.includes('OAUTH_TOKENS') ? 'Neu anmelden' : `Bei ${manifest.publisher} anmelden`}</Button>{item.browserSecrets?.includes('OAUTH_TOKENS') ? <Pill tone="green">angemeldet</Pill> : null}<small class="muted">{manifest.auth.note}</small></div> : null}
        </Card>
      ) : null}
      <div class="row-wrap">
        {http ? <Button icon="bolt" loading={busy === 'browser'} disabled={!cost.allowed} onClick={() => void run('browser', () => testInBrowser(item))}>Im Browser testen</Button> : null}
        {manifest.kind !== 'native' ? <Button icon="cloud" loading={busy === 'worker'} disabled={!cloud.value || !cost.allowed} onClick={() => void run('worker', () => testInWorker(item))}>Im Worker testen</Button> : null}
        <Button variant="ghost" icon="trash" onClick={async () => { if (await ask('Integration entfernen?', `${manifest.name} wird deinstalliert. Gespeicherte Schlüssel werden aus dem Tresor gelöscht.`, 'Entfernen', true)) { await uninstallIntegration(item); toast(`${manifest.name} entfernt.`, 'success'); } }}>Deinstallieren</Button>
      </div>
      <Card title="Berechtigungen">
        <p class="muted small">Kritische Aktionen brauchen deine Freigabe. Stufen werden aus Werkzeugnamen und Server-Hinweisen abgeleitet – Hinweise eines Servers können eine Stufe nur verschärfen.</p>
        <div class="perm-grid">{PERMISSION_LEVELS.map((level) => {
          const value = item.policy?.[level] ?? manifest.defaultPolicy[level] ?? 'approval';
          return <label key={level} class="perm-row"><span>{LEVEL_LABEL[level]}</span><select value={value} onChange={(event) => void setPolicy(item, level, (event.target as HTMLSelectElement).value as PermissionDecision)} aria-label={`Berechtigung ${LEVEL_LABEL[level]}`}>{(['auto', 'approval', 'blocked'] as const).map((decision) => <option key={decision} value={decision}>{DECISION_LABEL[decision]}</option>)}</select></label>;
        })}</div>
      </Card>
      {item.protocol || item.usage?.calls ? (
        <Card title="Monitoring">
          <Facts rows={[
            ['Protokoll', item.protocol?.version ? `${item.protocol.version} (${item.protocol.era === 'modern' ? 'ohne Sitzungen' : 'initialize-Handshake'})` : null],
            ['Server', item.serverInfo ? `${item.serverInfo.name} ${item.serverInfo.version}` : null],
            ['Letzte Verbindung', item.lastConnectedAt ? relTime(item.lastConnectedAt, now) : null],
            ['Letzte erfolgreiche Anfrage', item.lastSuccessAt ? relTime(item.lastSuccessAt, now) : null],
            ['Aufrufe / Fehler / Rate Limit', `${formatNumber(item.usage?.calls ?? 0)} / ${formatNumber(item.usage?.errors ?? 0)} / ${formatNumber(item.usage?.rateLimited ?? 0)}`],
            ['Letzte Antwortzeit', item.usage?.lastLatencyMs != null ? `${item.usage.lastLatencyMs} ms` : null],
            ['Verbindungsdauer gesamt', item.usage?.connectedMs ? `${Math.round(item.usage.connectedMs / 1000)} s` : null],
            ['Kontingente', 'UNKNOWN – der Anbieter meldet keine Limits über MCP; Aufrufe werden im Verbrauchsbuch gezählt'],
            ['Letzter Fehler', item.lastError ? `${item.lastError.message} (${relTime(item.lastError.at, now)})` : null],
          ]} />
        </Card>
      ) : null}
      {dialog}
    </div>
  );
}

function ToolList({ manifest, item }: { manifest: IntegrationManifest; item: InstalledIntegration | null }) {
  const tools = manifest.kind === 'api' ? (manifest.operations ?? []).map((op) => ({ name: op.name, description: op.description, level: op.level })) : manifest.kind === 'native' ? (manifest.nativeTools ?? []).map((name) => ({ name, description: 'natives Agentix-Werkzeug', level: null })) : (item?.tools ?? []).map((tool) => ({ name: tool.name, description: tool.description, level: tool.level }));
  if (!tools.length) return <p class="muted small">{manifest.kind === 'mcp' ? 'Werkzeuge werden beim ersten Verbindungstest automatisch erkannt.' : 'Keine Werkzeuge.'}</p>;
  return (
    <ul class="tool-list">{tools.map((tool, index) => {
      const override = item?.toolOverrides?.[tool.name];
      return (
        <li key={`${tool.name}-${index}`}><div><code>{tool.name}</code>{tool.level ? <Pill tone={tool.level === 'read' ? 'green' : tool.level === 'admin' || tool.level === 'delete' ? 'red' : 'amber'}>{LEVEL_LABEL[tool.level]}</Pill> : null}<p class="small muted clamp2">{tool.description}</p></div>
          {item && manifest.kind !== 'native' ? <select value={override ?? ''} aria-label={`Regel für ${tool.name}`} onChange={(event) => { const value = (event.target as HTMLSelectElement).value; void updateIntegration(item.id, { [`toolOverrides.${tool.name}`]: value || null }); }}><option value="">Stufe</option>{(['auto', 'approval', 'blocked'] as const).map((decision) => <option key={decision} value={decision}>{DECISION_LABEL[decision]}</option>)}</select> : null}
        </li>
      );
    })}</ul>
  );
}

/** GitHub: freigegebene Repositories ansehen und eines für einen neuen Chat wählen. */
function GitHubRepos({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const state = repoList.value;
  useEffect(() => { void loadRepos(); }, [secrets.value?.GITHUB_PAT]);
  return (
    <Card title="Repositories">
      <p class="small">{state?.error ? state.error : state ? `Dein GitHub-Token gibt Agentix Zugriff auf ${state.items.length} ${state.items.length === 1 ? 'Repository' : 'Repositories'}.` : 'Lade freigegebene Repositories …'} Agenten arbeiten im Repository, das du im Chat wählst – nicht nur im Worker-Repository.</p>
      <Button variant="primary" icon="git" onClick={() => setOpen(true)}>Repository wählen und Chat starten</Button>
      <RepoPicker open={open} allowNone={false} question="Mit welchem Repository willst du arbeiten? Danach öffnet sich ein neuer Chat, der dieses Repository nutzt." current={null}
        onClose={() => setOpen(false)}
        onPick={(repo) => { setOpen(false); if (!repo) return; composerPreset.value = { text: '', agent: true, modes: [], repo }; onClose(); navigate('chat'); }} />
    </Card>
  );
}

function Detail({ manifest, onClose }: { manifest: IntegrationManifest; onClose: () => void }) {
  const installed = integrations.value.find((item) => item.id === manifest.id) ?? null;
  const shown = installed ? manifestOf(installed) : manifest;
  const [busy, setBusy] = useState(false);
  const cost = costLabel(shown);
  const worker = workers.value[0] as (typeof workers.value)[number] & { capabilities?: Record<string, unknown> } | undefined;
  return (
    <Sheet open title={shown.name} onClose={onClose} wide>
      <div class="int-detail">
        <div class="int-detail-head"><IntegrationLogo manifest={shown} size={30} /><div><strong>{shown.name}</strong><small class="muted">{shown.publisher}</small></div></div>
        <div class="tag-row"><VerificationPill manifest={shown} /><Pill>{KIND_LABEL[shown.kind]}</Pill><Pill tone={cost.tone}>{cost.text}</Pill><Pill tone={shown.support === 'ready' ? 'green' : 'amber'}>{SUPPORT_LABEL[shown.support]}</Pill></div>
        <p>{shown.description}</p>
        {shown.supportNote ? <div class="run-note"><Icon name="info" size={14} /> {shown.supportNote}</div> : null}
        {shown.kind === 'native' ? <div class="run-note"><Icon name="check" size={14} /> In Agentix integriert – keine Installation nötig. {shown.resources.requires.length ? `Benötigt im Worker: ${shown.resources.requires.join(', ')}${worker?.capabilities ? ` (letzter Worker: ${shown.resources.requires.map((need) => `${need} ${worker.capabilities?.[need] ? 'vorhanden' : 'nicht gemessen/fehlt'}`).join(', ')})` : ''}.` : ''}</div> : null}
        {!installed && shown.kind !== 'native' && shown.support !== 'catalog-only' ? <Button variant="primary" icon="plus" loading={busy} disabled={!cloud.value} onClick={async () => { setBusy(true); try { await installIntegration(manifest, CATALOG_BY_ID.has(manifest.id) ? manifest.id : null); toast(`${manifest.name} installiert – jetzt Zugang einrichten und testen.`, 'success'); } catch (error) { toast(errorMessage(error), 'error'); } finally { setBusy(false); } }}>Installieren</Button> : null}
        {!cloud.value && shown.kind !== 'native' ? <p class="muted small">Integrationen werden in der Cloud-Datenbank gespeichert – bitte anmelden.</p> : null}
        {installed ? <InstalledPanel item={installed} /> : null}
        {manifest.id === 'github' ? <GitHubRepos onClose={onClose} /> : null}
        <Card title="Werkzeuge"><ToolList manifest={shown} item={installed} /></Card>
        <Card title="Details">
          <Facts rows={[
            ['Anbieter', shown.publisher],
            ['Kategorie', CATEGORY_LABEL[shown.category]],
            ['Version', shown.version],
            ['MCP-Registry', shown.registryName ?? null],
            ['Transport', transportText(shown.transport)],
            ['Alternativen', shown.alternatives?.map(transportText).join(' · ') || null],
            ['Läuft in', shown.runtime.map((runtime) => (runtime === 'runner' ? 'Cloud-Worker' : 'Browser')).join(', ')],
            ['Authentifizierung', { none: 'keine', bearer: 'Bearer-Token', header: 'API-Key-Header', basic: 'Benutzer + Token', query: 'API-Key (Query)', oauth: 'OAuth (PKCE)' }[shown.auth.type]],
            ['Kosten – Software', { free: 'kostenlos', paid: 'kostenpflichtig', unknown: 'unbekannt' }[shown.cost.software]],
            ['Kosten – Serverbetrieb', { runner: 'im eigenen Cloud-Worker', 'vendor-hosted': 'vom Hersteller betrieben', 'user-hosted': 'eigene Instanz', none: '–' }[shown.cost.serverOperation]],
            ['Kosten – Dienst/API', { free: 'kostenlos', 'free-tier': 'kostenloses Kontingent', paid: 'kostenpflichtig', unknown: 'unbekannt' }[shown.cost.service]],
            ['Kostenhinweis', shown.cost.notes],
            ['Netzwerk', shown.resources.network.join(', ') || null],
            ['Zuletzt geprüft', shown.lastVerified],
          ]} />
          {shown.setup.length ? <><h4>Einrichtung</h4><ol class="steps">{shown.setup.map((step) => <li key={step}>{step}</li>)}</ol></> : null}
          <div class="row-wrap">{shown.docsUrl ? <a class="link small" href={shown.docsUrl} target="_blank" rel="noopener noreferrer">Dokumentation <Icon name="external" size={12} /></a> : null}{[...shown.sources, ...shown.cost.sources].filter((source, index, all) => all.findIndex((other) => other.url === source.url) === index).map((source) => <a key={source.url} class="link small" href={source.url} target="_blank" rel="noopener noreferrer">{source.label} <Icon name="external" size={12} /></a>)}</div>
        </Card>
      </div>
    </Sheet>
  );
}

function RegistrySearch() {
  const [query, setQuery] = useState(''); const [results, setResults] = useState<RegistryEntry[] | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const search = async () => { if (!query.trim()) return; setBusy(true); setError(null); try { setResults(await searchMcpRegistry(query.trim())); } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); } };
  return (
    <div class="stack">
      <p class="muted small">Live-Suche im offiziellen MCP-Registry (registry.modelcontextprotocol.io). Einträge stammen von ihren Herausgebern und sind <strong>nicht geprüft</strong> – sie werden als Community-Integration mit fester Version hinzugefügt.</p>
      <form class="row-wrap" onSubmit={(event) => { event.preventDefault(); void search(); }}><input class="grow" type="search" value={query} placeholder="z. B. postgres, kalender, slack" onInput={(event) => setQuery((event.target as HTMLInputElement).value)} aria-label="MCP-Registry durchsuchen" /><Button type="submit" icon="search" loading={busy}>Suchen</Button></form>
      {error ? <div class="run-note error">{error}</div> : null}
      {results && !results.length ? <p class="muted">Keine Treffer.</p> : null}
      <div class="registry-list">{(results ?? []).map((entry) => (
        <article class="registry-row" key={`${entry.name}@${entry.version}`}>
          <IntegrationLogo manifest={{ id: entry.name, name: entry.title, publisher: entry.name.split('/')[0] ?? '', registryName: entry.name, docsUrl: entry.websiteUrl, category: 'automation', verification: 'custom' } as unknown as IntegrationManifest} />
          <div class="grow"><strong>{entry.title}</strong> <small class="muted">{entry.name} · {entry.version}</small><p class="small clamp2">{entry.description}</p>
            <div class="tag-row">{entry.remotes.map((remote, index) => <Pill key={`${remote.url}-${index}`}>Remote {remote.type}</Pill>)}{entry.packages.map((pkg, index) => <Pill key={`${pkg.identifier}-${index}`}>{pkg.registryType} {pkg.identifier}</Pill>)}<Pill>Community – ungeprüft</Pill></div></div>
          <Button size="sm" icon="plus" disabled={!cloud.value} onClick={async () => { try { const item = await addFromRegistry(entry); toast(`${entry.title} hinzugefügt (ungeprüft).`, 'success'); navigate('integrations', item.id); } catch (err) { toast(errorMessage(err), 'error'); } }}>Hinzufügen</Button>
        </article>
      ))}</div>
    </div>
  );
}

function CustomServer() {
  const [form, setForm] = useState({ name: '', description: '', type: 'streamable-http' as McpTransport['type'], url: '', command: '', args: '', auth: 'none' as 'none' | 'bearer' | 'header', header: 'X-Api-Key', secret: '', env: '', keywords: '' });
  const [json, setJson] = useState(''); const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const add = async () => {
    setBusy(true);
    try {
      const transport: McpTransport = form.type === 'stdio' ? { type: 'stdio', command: form.command.trim(), args: form.args.split(/\s+/).filter(Boolean), package: null, cwd: 'scratch' } : { type: form.type, url: form.url.trim() };
      const env = form.env.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => { const [name, ...rest] = line.split('='); return { name: name.trim().toUpperCase(), value: rest.join('=').trim() }; });
      const auth = form.auth === 'bearer' ? { type: 'bearer' as const, secret: 'TOKEN', label: 'Bearer-Token' } : form.auth === 'header' ? { type: 'header' as const, header: form.header.trim(), secret: 'API_KEY', label: `API-Key (${form.header})` } : { type: 'none' as const };
      const item = await addCustomServer({ name: form.name.trim(), description: form.description.trim(), transport, auth, env: env.map((entry) => ({ name: entry.name, description: entry.name, secret: /KEY|TOKEN|SECRET|PASSWORD/.test(entry.name), required: true, example: /KEY|TOKEN|SECRET|PASSWORD/.test(entry.name) ? undefined : entry.value })), keywords: form.keywords.split(',').map((word) => word.trim().toLowerCase()).filter(Boolean) });
      if (form.secret && auth.type !== 'none') await saveIntegrationSecret(item, auth.secret, form.secret);
      for (const entry of env) if (/KEY|TOKEN|SECRET|PASSWORD/.test(entry.name) && entry.value) await saveIntegrationSecret(item, entry.name, entry.value);
      toast(`${form.name} hinzugefügt – jetzt testen.`, 'success');
      navigate('integrations', item.id);
    } catch (error) { toast(errorMessage(error), 'error'); } finally { setBusy(false); }
  };
  const importJson = async () => {
    setBusy(true);
    try {
      const result = importMcpConfig(json);
      if (result.errors.length) toast(result.errors.join(' · '), 'error');
      const parsed = JSON.parse(json); const servers = parsed.mcpServers ?? parsed.servers ?? {};
      for (const manifest of result.manifests) {
        const item = await installIntegration(manifest, null);
        const raw = Object.entries(servers as Record<string, { env?: Record<string, string>; headers?: Record<string, string> }>).find(([name]) => `custom-${name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)}` === manifest.id)?.[1];
        for (const [name, value] of Object.entries(raw?.env ?? {})) if (/key|token|secret|password|auth/i.test(name) && value && secrets.value) await saveIntegrationSecret(item, name.toUpperCase().replace(/[^A-Z0-9_]/g, '_'), value);
        const authHeader = Object.entries(raw?.headers ?? {}).find(([key]) => key.toLowerCase() === 'authorization')?.[1];
        if (authHeader && secrets.value) await saveIntegrationSecret(item, 'TOKEN', authHeader.replace(/^Bearer\s+/i, ''));
      }
      if (result.manifests.length) { toast(`${result.manifests.length} Server importiert. Geheimnisse wurden verschlüsselt im Tresor abgelegt, nicht in der Datenbank.`, 'success'); setJson(''); }
    } catch (error) { toast(errorMessage(error), 'error'); } finally { setBusy(false); }
  };
  return (
    <div class="stack">
      <Card title="Eigenen MCP-Server hinzufügen">
        <form class="stack" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <Field label="Name *"><input value={form.name} required onInput={(event) => set({ name: (event.target as HTMLInputElement).value })} /></Field>
          <Field label="Beschreibung"><input value={form.description} onInput={(event) => set({ description: (event.target as HTMLInputElement).value })} /></Field>
          <Field label="Transport"><select value={form.type} onChange={(event) => set({ type: (event.target as HTMLSelectElement).value as McpTransport['type'] })}><option value="streamable-http">Streamable HTTP (empfohlen)</option><option value="sse">HTTP+SSE (veraltet)</option><option value="stdio">stdio – Prozess im Cloud-Worker</option></select></Field>
          {form.type === 'stdio' ? (<>
            <Field label="Befehl *" hint="Nur ein Programmname, keine Shell – z. B. npx, uvx, node, docker"><input value={form.command} required onInput={(event) => set({ command: (event.target as HTMLInputElement).value })} placeholder="npx" /></Field>
            <Field label="Argumente" hint="Mit Leerzeichen getrennt, bitte feste Versionen verwenden"><input value={form.args} onInput={(event) => set({ args: (event.target as HTMLInputElement).value })} placeholder="-y paket@1.2.3" /></Field>
          </>) : <Field label="Server-URL *" hint="HTTPS"><input type="url" value={form.url} required onInput={(event) => set({ url: (event.target as HTMLInputElement).value })} placeholder="https://mcp.example.com/mcp" /></Field>}
          <Field label="Authentifizierung"><select value={form.auth} onChange={(event) => set({ auth: (event.target as HTMLSelectElement).value as 'none' | 'bearer' | 'header' })}><option value="none">keine</option><option value="bearer">Bearer-Token</option><option value="header">API-Key im Header</option></select></Field>
          {form.auth === 'header' ? <Field label="Header-Name"><input value={form.header} onInput={(event) => set({ header: (event.target as HTMLInputElement).value })} /></Field> : null}
          {form.auth !== 'none' ? <Field label="Token / Schlüssel" hint="wird verschlüsselt im Tresor gespeichert"><input type="password" autoComplete="off" value={form.secret} onInput={(event) => set({ secret: (event.target as HTMLInputElement).value })} /></Field> : null}
          <Field label="Umgebungsvariablen" hint="eine pro Zeile, NAME=wert – Namen mit KEY/TOKEN/SECRET/PASSWORD werden als Geheimnis behandelt"><textarea rows={3} value={form.env} onInput={(event) => set({ env: (event.target as HTMLTextAreaElement).value })} /></Field>
          <Field label="Stichwörter" hint="Kommagetrennt – daran erkennt der Supervisor, wann die Integration gebraucht wird"><input value={form.keywords} onInput={(event) => set({ keywords: (event.target as HTMLInputElement).value })} placeholder="kalender, termin" /></Field>
          <Button type="submit" variant="primary" icon="plus" loading={busy} disabled={!cloud.value}>Hinzufügen</Button>
        </form>
      </Card>
      <Card title="Konfiguration importieren">
        <p class="muted small">Übliches Format {'{"mcpServers": {…}}'} (z. B. aus Claude Desktop oder VS Code). Geheimnisse aus env/headers landen verschlüsselt im Tresor, nie in der Datenbank.</p>
        <textarea rows={6} value={json} onInput={(event) => setJson((event.target as HTMLTextAreaElement).value)} placeholder={'{\n  "mcpServers": {\n    "kalender": { "url": "https://…/mcp" }\n  }\n}'} aria-label="MCP-Konfiguration (JSON)" />
        <Button icon="download" loading={busy} disabled={!json.trim() || !cloud.value} onClick={() => void importJson()}>Importieren</Button>
      </Card>
    </div>
  );
}

export function IntegrationsView() {
  const current = route.value;
  const [tab, setTab] = useState<Tab>('discover');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<IntegrationCategory | 'all'>('all');
  const [origin, setOrigin] = useState<'all' | 'official' | 'verified' | 'community'>('all');
  const [kind, setKind] = useState<'all' | 'mcp' | 'api' | 'native'>('all');
  const [freeOnly, setFreeOnly] = useState(false);
  const installedById = useMemo(() => new Map(integrations.value.map((item) => [item.id, item])), [integrations.value]);
  const customManifests = integrations.value.filter((item) => !item.catalogId).map((item) => item.manifest);
  const all = [...INTEGRATION_CATALOG, ...customManifests];
  const detail = current.id ? all.find((manifest) => manifest.id === current.id) ?? null : null;
  useEffect(() => { if (current.id && !detail && integrations.value.length) navigate('integrations'); }, [current.id, detail]);
  const text = query.trim().toLowerCase();
  const list = INTEGRATION_CATALOG.filter((manifest) => (category === 'all' || manifest.category === category) && (origin === 'all' || manifest.verification === origin) && (kind === 'all' || manifest.kind === kind)
    && (!freeOnly || costLabel(manifest).tone === 'green') && (!text || `${manifest.name} ${manifest.description} ${manifest.publisher} ${manifest.keywords.join(' ')}`.toLowerCase().includes(text)));
  const installedList = integrations.value.map((item) => ({ item, manifest: manifestOf(item) }));
  return (
    <div class="content">
      <PageHeader title="Integrationen">Verbinde Dienste per MCP oder API – Agenten bekommen nur, was ihre Aufgabe braucht.</PageHeader>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'discover', label: 'Entdecken', count: INTEGRATION_CATALOG.length }, { id: 'installed', label: 'Installiert', count: integrations.value.length }, { id: 'registry', label: 'MCP-Registry' }, { id: 'custom', label: 'Eigener Server' }]} />
      {tab === 'discover' ? (
        <>
          <div class="filter-bar">
            <input type="search" class="grow" placeholder="Integrationen durchsuchen" value={query} onInput={(event) => setQuery((event.target as HTMLInputElement).value)} aria-label="Integrationen durchsuchen" />
            <select value={origin} onChange={(event) => setOrigin((event.target as HTMLSelectElement).value as typeof origin)} aria-label="Herkunft"><option value="all">Alle Herkünfte</option><option value="official">Offiziell</option><option value="verified">Geprüft</option><option value="community">Community</option></select>
            <select value={kind} onChange={(event) => setKind((event.target as HTMLSelectElement).value as typeof kind)} aria-label="Art"><option value="all">Alle Arten</option><option value="mcp">MCP</option><option value="api">API</option><option value="native">Integriert</option></select>
            <label class="check"><input type="checkbox" checked={freeOnly} onChange={(event) => setFreeOnly((event.target as HTMLInputElement).checked)} /> nur kostenlos</label>
          </div>
          <div class="chip-row" role="group" aria-label="Kategorien">
            <button type="button" class={`chip ${category === 'all' ? 'active' : ''}`} onClick={() => setCategory('all')}>Alle</button>
            {(Object.keys(CATEGORY_LABEL) as IntegrationCategory[]).map((id) => <button type="button" key={id} class={`chip ${category === id ? 'active' : ''}`} onClick={() => setCategory(id)}>{CATEGORY_LABEL[id]}</button>)}
          </div>
          {list.length ? <div class="int-grid">{list.map((manifest) => <IntegrationCard key={manifest.id} manifest={manifest} installed={installedById.get(manifest.id) ?? null} onOpen={() => navigate('integrations', manifest.id)} />)}</div> : <Empty icon="search" title="Keine Treffer">Filter anpassen oder im MCP-Registry suchen.</Empty>}
        </>
      ) : null}
      {tab === 'installed' ? (installedList.length ? <div class="int-grid">{installedList.map(({ item, manifest }) => <IntegrationCard key={item.id} manifest={manifest} installed={item} onOpen={() => navigate('integrations', item.id)} />)}</div>
        : <Empty icon="link" title="Noch keine Integration installiert" action={<Button onClick={() => setTab('discover')}>Katalog öffnen</Button>}>Integrierte Werkzeuge (Dateien, Browser, Blender …) stehen den Agenten ohne Installation zur Verfügung.</Empty>) : null}
      {tab === 'registry' ? <RegistrySearch /> : null}
      {tab === 'custom' ? <CustomServer /> : null}
      {detail ? <Detail manifest={detail} onClose={() => navigate('integrations')} /> : null}
    </div>
  );
}
