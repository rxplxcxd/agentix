import { useEffect, useMemo, useState } from 'preact/hooks';
import { chat } from '../../core/providers/chat';
import { evaluateCost } from '../../core/costPolicy';
import { providerTemplate } from '../../core/providers/registry';
import { modelDocId, type ModelCapability, type ModelRecord } from '../../core/types';
import { errorMessage, formatBytes, formatNumber } from '../../core/util';
import { relTime } from '../hooks';
import { githubModelsCatalog, huggingFaceGgufFiles, huggingFaceSearch, openRouterCatalog, providerCatalog, recordFromCatalog, runnerFit, type CatalogEntry } from '../services/catalog';
import { browserEndpoint } from '../services/chat';
import { db, effectiveSettings, models, providers, resources, secrets, toast } from '../state';
import { Icon } from '../ui/icons';
import { Button, Card, Empty, PageHeader, Pill, Sheet, Tabs, Toggle, useConfirm, VirtualList } from '../ui/primitives';

type Source = 'free' | 'openrouter' | 'github-models' | 'huggingface' | 'installed';
const CAP_LABEL: Record<string, string> = { chat: 'Chat', tools: 'Tool Calling', vision: 'Vision', reasoning: 'Reasoning', 'long-context': 'Langer Kontext', code: 'Code', json: 'JSON', streaming: 'Streaming' };
const FIT_LABEL = { yes: 'passt in den Cloud-Runner (16 GB RAM)', tight: 'knapp – evtl. langsam', no: 'zu groß für den Cloud-Runner', unknown: 'Größe unbekannt' } as const;

function CostPill({ entry }: { entry: Pick<CatalogEntry, 'costClass'> }) {
  const map = { free: ['green', 'kostenlos'], 'free-tier': ['green', 'Free-Tier'], local: ['blue', 'lokal / Open Weights'], paid: ['red', 'kostenpflichtig'], unknown: ['neutral', 'Kosten UNKNOWN'] } as const;
  const [tone, label] = map[entry.costClass];
  return <Pill tone={tone}>{label}</Pill>;
}

function EntryCard({ entry, onOpen, compare, onCompare }: { entry: CatalogEntry; onOpen: () => void; compare: boolean; onCompare: () => void }) {
  const registered = models.value.some((model) => model.id === entry.key || (entry.source === 'huggingface' && model.modelId.startsWith(`hf.co/${entry.modelId}`)));
  return (
    <article class="model-card">
      <button type="button" class="model-card-main" onClick={onOpen}>
        <div class="model-card-top"><strong class="clamp1">{entry.name}</strong>{registered ? <Pill tone="blue" dot>registriert</Pill> : null}</div>
        <small class="muted clamp1">{entry.vendor} · {entry.sourceLabel}{entry.version ? ` · ${entry.version}` : ''}</small>
        <div class="tag-row"><CostPill entry={entry} />{entry.capabilities.filter((cap) => cap !== 'chat').map((cap) => <Pill key={cap}>{CAP_LABEL[cap] ?? cap}</Pill>)}</div>
        <small class="muted">Kontext {entry.contextWindow ? formatNumber(entry.contextWindow) : 'UNKNOWN'}{entry.parameters ? ` · ${entry.parameters}` : ''}{entry.downloads != null ? ` · ${formatNumber(entry.downloads)} Downloads` : ''}</small>
      </button>
      <label class="compare-check"><input type="checkbox" checked={compare} onChange={onCompare} /> vergleichen</label>
    </article>
  );
}

function EntryDetail({ entry, onClose }: { entry: CatalogEntry; onClose: () => void }) {
  const [quants, setQuants] = useState<CatalogEntry['quantizations'] | null>(null);
  const [quant, setQuant] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (entry.source === 'huggingface') void huggingFaceGgufFiles(entry.modelId).then((files) => { setQuants(files); setQuant(files.find((file) => runnerFit(file.bytes) === 'yes')?.name ?? files[0]?.name ?? ''); }, (err) => setError(errorMessage(err))); }, [entry.key]);
  const providerId = entry.providerTemplateId ? providers.value.find((provider) => provider.templateId === entry.providerTemplateId)?.id ?? null : null;
  const provider = providerId ? providers.value.find((item) => item.id === providerId) ?? null : null;
  const decision = provider ? evaluateCost(effectiveSettings.value.costPolicy, provider, entry.modelId, entry.pricing) : null;
  const selected = quants?.find((item) => item.name === quant) ?? null;
  const add = async (runtime: 'hosted' | 'runner-ollama') => {
    setBusy(true);
    try {
      if (runtime === 'runner-ollama') {
        if (!providers.value.some((item) => item.id === 'ollama-runner')) {
          const now = new Date().toISOString();
          await db.value!.set('providers/ollama-runner', { id: 'ollama-runner', templateId: 'ollama-runner', label: 'Ollama im Cloud-Runner', baseUrl: '', enabled: true, freeConfirmed: true, secretName: null, hasBrowserSecret: false, createdAt: now, updatedAt: now });
        }
        const record = recordFromCatalog(entry, 'ollama-runner', { runtime, quantization: selected ?? undefined });
        await db.value!.set(`models/${modelDocId(record.id)}`, record as unknown as Record<string, unknown>);
        toast(`${record.label} registriert. Der Cloud-Runner lädt die Gewichte beim ersten Einsatz direkt von Hugging Face und hält sie im Actions-Cache.`, 'success');
      } else {
        if (!providerId) throw new Error(`Zuerst ${providerTemplate(entry.providerTemplateId ?? '')?.label ?? 'den Provider'} unter Einrichtung → KI-Provider anlegen.`);
        const record = recordFromCatalog(entry, providerId);
        await db.value!.set(`models/${modelDocId(record.id)}`, record as unknown as Record<string, unknown>);
        toast(`${record.label} hinzugefügt.`, 'success');
      }
      onClose();
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <div class="model-detail">
      <div class="tag-row"><CostPill entry={entry} />{entry.capabilities.map((cap) => <Pill key={cap}>{CAP_LABEL[cap] ?? cap}</Pill>)}</div>
      <dl class="kv">
        <dt>Modell-ID</dt><dd><code>{entry.modelId}</code></dd>
        <dt>Anbieter / Quelle</dt><dd>{entry.vendor} · {entry.sourceLabel}</dd>
        <dt>Version</dt><dd>{entry.version ?? 'UNKNOWN'}</dd>
        <dt>Lizenz</dt><dd>{entry.license ?? 'UNKNOWN'}</dd>
        <dt>Kontextfenster</dt><dd>{entry.contextWindow ? `${formatNumber(entry.contextWindow)} Tokens (technisch, kein Kontingent)` : 'UNKNOWN'}</dd>
        <dt>Modellgröße</dt><dd>{entry.parameters ?? (entry.sizeBytes ? formatBytes(entry.sizeBytes) : 'UNKNOWN')}</dd>
        <dt>Laufzeiten</dt><dd>{entry.runtimes.map((runtime) => ({ hosted: 'gehostet beim Anbieter', 'runner-ollama': 'Cloud-Runner (Ollama, CPU)', 'local-ollama': 'eigener PC (Ollama)' })[runtime]).join(' · ') || 'UNKNOWN'}</dd>
        <dt>Hardware</dt><dd>{entry.hardware}</dd>
        <dt>Kosten</dt><dd>{entry.costNote}</dd>
        {entry.pricing ? <><dt>Preis</dt><dd>{entry.pricing.inputPerMTok ?? '?'} $ / {entry.pricing.outputPerMTok ?? '?'} $ pro 1 M Tokens (Ein/Aus)</dd></> : null}
        {decision ? <><dt>Kostenpolitik</dt><dd class={decision.allowed ? '' : 'text-red'}>{decision.allowed ? 'erlaubt' : 'blockiert'} – {decision.reason}</dd></> : null}
      </dl>
      {entry.description ? <p class="muted small">{entry.description}</p> : null}
      {entry.url ? <a class="link small" href={entry.url} target="_blank" rel="noopener noreferrer">Modellseite öffnen <Icon name="external" size={12} /></a> : null}
      {entry.source === 'huggingface' ? (
        <Card title="Open Weights im Cloud-Runner ausführen">
          <ol class="pipeline">
            <li><strong>1 Katalogeintrag</strong> – Metadaten aus dem Hugging Face Hub (diese Ansicht).</li>
            <li><strong>2 Download</strong> – erfolgt erst im Cloud-Runner direkt von Hugging Face (<code>ollama pull hf.co/…</code>), keine Kopie über Agentix.</li>
            <li><strong>3 Speicherung</strong> – Gewichte im GitHub-Actions-Cache des Projekt-Repos (max. 10 GB, Verfall nach 7 Tagen ohne Nutzung). Nie in Firestore oder Git.</li>
            <li><strong>4 Registrierung</strong> – Eintrag in deinem Modellverzeichnis (Schaltfläche unten).</li>
            <li><strong>5 Inferenz</strong> – CPU-Inferenz über Ollama im Worker; erst nach dem ersten erfolgreichen Lauf als „bereit“ markiert.</li>
          </ol>
          {error ? <p class="run-note error">{error}</p> : null}
          {quants === null && !error ? <p class="muted small">Lese GGUF-Dateien…</p> : null}
          {quants && !quants.length ? <p class="run-note">Dieses Repository enthält keine GGUF-Dateien und ist nicht direkt mit Ollama ausführbar.</p> : null}
          {quants?.length ? (
            <div class="quant-list" role="radiogroup" aria-label="Quantisierung">
              {quants.map((item) => <label key={item.file} class={`quant ${quant === item.name ? 'active' : ''}`}><input type="radio" name="quant" checked={quant === item.name} onChange={() => setQuant(item.name)} /><strong>{item.name}</strong><span>{formatBytes(item.bytes)}</span><Pill tone={runnerFit(item.bytes) === 'yes' ? 'green' : runnerFit(item.bytes) === 'tight' ? 'amber' : 'red'}>{FIT_LABEL[runnerFit(item.bytes)]}</Pill></label>)}
            </div>
          ) : null}
          <Button variant="primary" icon="cube" loading={busy} disabled={!quants?.length || runnerFit(selected?.bytes ?? null) === 'no'} onClick={() => void add('runner-ollama')}>Für den Cloud-Runner registrieren</Button>
        </Card>
      ) : (
        <div class="row-wrap">
          <Button variant="primary" icon="plus" loading={busy} onClick={() => void add('hosted')} disabled={entry.costClass === 'paid' && effectiveSettings.value.costPolicy.zeroCostMode}>Zum Modellverzeichnis hinzufügen</Button>
          {!providerId ? <span class="muted small">Provider noch nicht eingerichtet.</span> : null}
        </div>
      )}
      {error && entry.source !== 'huggingface' ? <p class="run-note error">{error}</p> : null}
    </div>
  );
}

function InstalledRow({ model }: { model: ModelRecord }) {
  const [busy, setBusy] = useState(false);
  const { ask, dialog } = useConfirm();
  const provider = providers.value.find((item) => item.id === model.providerId);
  const decision = provider ? evaluateCost(effectiveSettings.value.costPolicy, provider, model.modelId, model.pricing) : null;
  const test = async () => {
    if (!provider) return;
    setBusy(true);
    const started = Date.now();
    try {
      const response = await resources.guard({ providerId: model.providerId, model: model.modelId, estimate: { inputTokens: 30, outputTokens: 10 }, purpose: 'test', holder: 'hub' }, () => chat(browserEndpoint(provider), { model: model.modelId, messages: [{ role: 'user', content: 'Antworte nur mit: OK' }], maxTokens: 10 }));
      await db.value!.update(`models/${modelDocId(model.id)}`, { lastTest: { at: new Date().toISOString(), ok: true, message: response.text.trim().slice(0, 60), latencyMs: Date.now() - started }, 'status.inferenceReady': true });
      toast(`${model.label}: Antwort in ${Date.now() - started} ms`, 'success');
    } catch (error) {
      await db.value!.update(`models/${modelDocId(model.id)}`, { lastTest: { at: new Date().toISOString(), ok: false, message: errorMessage(error).slice(0, 200) } });
      toast(errorMessage(error), 'error');
    } finally { setBusy(false); }
  };
  return (
    <div class="installed-row">
      <div class="installed-main"><strong class="clamp1">{model.label}</strong><small class="muted">{model.providerId} · {model.modelId}</small>
        <div class="tag-row">{model.capabilities.filter((cap) => cap !== 'chat').map((cap) => <Pill key={cap}>{CAP_LABEL[cap] ?? cap}</Pill>)}<Pill tone={model.status.inferenceReady ? 'green' : model.status.inferenceReady === false ? 'red' : 'neutral'}>{model.status.inferenceReady ? 'getestet' : model.runtimes.includes('runner-ollama') ? (model.status.downloaded === 'no' ? 'Download beim ersten Einsatz' : 'im Runner-Cache') : 'ungetestet'}</Pill>{decision && !decision.allowed ? <Pill tone="red">blockiert</Pill> : null}</div>
        {model.lastTest ? <small class={model.lastTest.ok ? 'muted' : 'text-red'}>Test {relTime(model.lastTest.at)}: {model.lastTest.message}{model.lastTest.latencyMs ? ` (${model.lastTest.latencyMs} ms)` : ''}</small> : null}
      </div>
      <div class="installed-actions">
        <Toggle checked={model.enabled} onChange={(value) => void db.value!.update(`models/${modelDocId(model.id)}`, { enabled: value })} label="" />
        {!model.runtimes.includes('runner-ollama') ? <Button size="sm" loading={busy} onClick={() => void test()}>Testen</Button> : null}
        <Button size="sm" variant="ghost" icon="trash" onClick={async () => { if (await ask('Modell entfernen?', `${model.label} wird aus dem Verzeichnis entfernt. Gewichte im Runner-Cache verfallen automatisch nach 7 Tagen ohne Nutzung.`, 'Entfernen', true)) await db.value!.delete(`models/${modelDocId(model.id)}`); }} aria-label="Entfernen" />
      </div>
      {dialog}
    </div>
  );
}

export function HubView() {
  const [source, setSource] = useState<Source>('free');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caps, setCaps] = useState<ModelCapability[]>([]);
  const [minContext, setMinContext] = useState(0);
  const [onlyFree, setOnlyFree] = useState(true);
  const [open, setOpen] = useState<CatalogEntry | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  const load = async () => {
    setLoading(true); setError(null);
    try {
      if (source === 'installed') { setEntries([]); return; }
      if (source === 'huggingface') { setEntries(query.trim().length >= 2 ? await huggingFaceSearch(query.trim(), { ggufOnly: true }) : []); return; }
      const lists: CatalogEntry[][] = [];
      if (source === 'openrouter' || source === 'free') lists.push(await openRouterCatalog().catch((err) => { setError(`OpenRouter: ${errorMessage(err)}`); return []; }));
      if (source === 'github-models' || source === 'free') lists.push(await githubModelsCatalog(secrets.value?.GITHUB_PAT ?? null).catch((err) => { if (source === 'github-models') setError(`GitHub Models: ${errorMessage(err)}`); return []; }));
      if (source === 'free' && secrets.value) for (const provider of providers.value.filter((item) => !['openrouter', 'github-models', 'ollama-runner'].includes(item.templateId))) lists.push(await providerCatalog(provider).catch(() => []));
      setEntries(lists.flat());
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [source]);
  const filtered = useMemo(() => entries.filter((entry) =>
    (!query || source === 'huggingface' || `${entry.name} ${entry.modelId} ${entry.vendor}`.toLowerCase().includes(query.toLowerCase())) &&
    (!onlyFree || entry.costClass !== 'paid') && caps.every((cap) => entry.capabilities.includes(cap)) && (!minContext || (entry.contextWindow ?? 0) >= minContext)), [entries, query, onlyFree, caps, minContext]);
  const comparing = entries.filter((entry) => compare.includes(entry.key));
  const installed = models.value;
  return (
    <div class="content">
      <PageHeader eyebrow="Modelle entdecken & verwalten" title="Model Hub" actions={<Pill tone={effectiveSettings.value.costPolicy.zeroCostMode ? 'green' : 'red'} dot>{effectiveSettings.value.costPolicy.zeroCostMode ? 'FREE_ONLY' : 'Kosten erlaubt'}</Pill>}>Ein Katalogeintrag ist keine Recheninfrastruktur: Agentix zeigt getrennt, wo ein Modell läuft, wo Gewichte liegen und ob es getestet ist.</PageHeader>
      <Tabs value={source} onChange={(value) => { setSource(value); setCompare([]); }} tabs={[{ id: 'free', label: 'Kostenlos nutzbar', icon: 'bolt' }, { id: 'openrouter', label: 'OpenRouter' }, { id: 'github-models', label: 'GitHub Models' }, { id: 'huggingface', label: 'Open Weights (HF)' }, { id: 'installed', label: 'Mein Verzeichnis', count: installed.length }]} />
      {source !== 'installed' ? (
        <div class="hub-filters">
          <form class="search-box" onSubmit={(event) => { event.preventDefault(); if (source === 'huggingface') void load(); }}><Icon name="search" size={16} /><input type="search" placeholder={source === 'huggingface' ? 'Modell suchen (z. B. qwen coder gguf) und Enter' : 'Filtern: Name, Anbieter…'} value={query} onInput={(event) => setQuery((event.target as HTMLInputElement).value)} aria-label="Suchen" /></form>
          <div class="chip-row">
            {(['tools', 'vision', 'reasoning', 'long-context'] as ModelCapability[]).map((cap) => <button type="button" key={cap} class={`chip ${caps.includes(cap) ? 'active' : ''}`} onClick={() => setCaps(caps.includes(cap) ? caps.filter((item) => item !== cap) : [...caps, cap])} aria-pressed={caps.includes(cap)}>{CAP_LABEL[cap]}</button>)}
            <select value={minContext} onChange={(event) => setMinContext(Number((event.target as HTMLSelectElement).value))} aria-label="Mindestkontext"><option value={0}>Kontext: alle</option><option value={32000}>≥ 32 k</option><option value={128000}>≥ 128 k</option><option value={1000000}>≥ 1 M</option></select>
            <button type="button" class={`chip ${onlyFree ? 'active' : ''}`} onClick={() => setOnlyFree(!onlyFree)} aria-pressed={onlyFree}>nur kostenlos</button>
          </div>
        </div>
      ) : null}
      {error ? <p class="run-note error">{error}</p> : null}
      {comparing.length >= 2 ? (
        <Card title={`Vergleich (${comparing.length})`} actions={<Button size="sm" variant="ghost" onClick={() => setCompare([])}>Leeren</Button>}>
          <div class="table-wrap"><table class="compare-table"><thead><tr><th /> {comparing.map((entry) => <th key={entry.key}>{entry.name}</th>)}</tr></thead><tbody>
            {([['Quelle', (e: CatalogEntry) => e.sourceLabel], ['Kosten', (e: CatalogEntry) => e.costNote], ['Kontext', (e: CatalogEntry) => (e.contextWindow ? formatNumber(e.contextWindow) : 'UNKNOWN')], ['Tool Calling', (e: CatalogEntry) => (e.capabilities.includes('tools') ? 'ja' : 'nein')], ['Vision', (e: CatalogEntry) => (e.capabilities.includes('vision') ? 'ja' : 'nein')], ['Reasoning', (e: CatalogEntry) => (e.capabilities.includes('reasoning') ? 'ja' : 'nein')], ['Lizenz', (e: CatalogEntry) => e.license ?? 'UNKNOWN'], ['Laufzeit', (e: CatalogEntry) => e.runtimes.join(', ')]] as const).map(([label, get]) => <tr key={label}><th>{label}</th>{comparing.map((entry) => <td key={entry.key}>{get(entry)}</td>)}</tr>)}
          </tbody></table></div>
        </Card>
      ) : null}
      {source === 'installed' ? (
        installed.length ? <div class="installed-list">{[...installed].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.label.localeCompare(b.label)).map((model) => <InstalledRow key={model.id} model={model} />)}</div>
          : <Empty icon="cube" title="Noch keine Modelle registriert">Richte einen kostenlosen Provider ein (Einrichtung → KI-Provider) oder füge Modelle aus den Katalogen hinzu.</Empty>
      ) : loading ? <p class="muted center">Lade Katalog…</p> : filtered.length ? (
        <>
          <p class="muted small">{filtered.length} Modelle{entries.length !== filtered.length ? ` (von ${entries.length})` : ''}</p>
          <VirtualList items={filtered} rowHeight={132} height={Math.min(900, typeof window !== 'undefined' ? window.innerHeight - 260 : 600)} render={(entry) => <EntryCard key={entry.key} entry={entry} onOpen={() => setOpen(entry)} compare={compare.includes(entry.key)} onCompare={() => setCompare(compare.includes(entry.key) ? compare.filter((key) => key !== entry.key) : [...compare, entry.key].slice(-4))} />} />
        </>
      ) : <Empty icon="search" title={source === 'huggingface' && query.length < 2 ? 'Open-Weights-Modelle suchen' : 'Keine Treffer'}>{source === 'huggingface' ? 'Suche im Hugging Face Hub nach GGUF-Modellen, die im Cloud-Runner per Ollama ausgeführt werden können.' : 'Filter anpassen oder anderen Katalog wählen.'}</Empty>}
      <Sheet open={Boolean(open)} title={open?.name ?? ''} onClose={() => setOpen(null)} wide>{open ? <EntryDetail entry={open} onClose={() => setOpen(null)} /> : null}</Sheet>
    </div>
  );
}
