import { useMemo, useState } from 'preact/hooks';
import { AGENT_ROLES, CAP_LABEL, COLLECTION_PRESETS, describeFilter, filterModels, resolveCollection, ROLE_LABEL, type ModelCollection, type ModelFilter } from '../../core/collections';
import { capabilityState, TEST_LABEL } from '../../core/modelTests';
import { HealthBook } from '../../core/providers/health';
import { providerTemplate } from '../../core/providers/registry';
import { modelDocId, type ModelCapability, type ModelRecord, type ModelTestId } from '../../core/types';
import { errorMessage, formatNumber } from '../../core/util';
import { relTime } from '../hooks';
import { createCollection, deleteCollection, duplicateCollection, exportAll, healthBlocked, importFromText, setAgentGroup, syncModelCatalog, testModel, testProviderInWorker, updateCollection } from '../services/modelHub';
import { collections, db, effectiveSettings, models, providerHealth, providers, toast } from '../state';
import { Icon } from '../ui/icons';
import { Button, Card, Empty, Field, Pill, Sheet, Toggle, useConfirm, VirtualList } from '../ui/primitives';

const FILTER_CAPS: ModelCapability[] = ['tools', 'code', 'reasoning', 'vision', 'image-generation', 'image-editing', 'audio-input', 'audio-output', 'video-input', 'json', 'streaming', 'web-search', 'embeddings'];
const SOURCE_MARK = { tested: '✓', declared: '', heuristic: '≈' } as const;
const SOURCE_TITLE = { tested: 'durch Test bestätigt', declared: 'laut Anbieter', heuristic: 'Schätzung nach Modellfamilie – noch nicht getestet' } as const;

function CapBadges({ model }: { model: ModelRecord }) {
  const caps = FILTER_CAPS.filter((cap) => capabilityState(model, cap).state !== 'unknown' || model.capEvidence?.[cap]);
  return (
    <div class="tag-row">
      {caps.map((cap) => {
        const state = capabilityState(model, cap);
        if (state.state === 'no') return <Pill key={cap} tone="red">{CAP_LABEL[cap]} ✗</Pill>;
        return <span key={cap} title={SOURCE_TITLE[state.source ?? 'declared']}><Pill tone={state.source === 'tested' ? 'green' : undefined}>{CAP_LABEL[cap]}{state.source ? ` ${SOURCE_MARK[state.source]}` : ''}</Pill></span>;
      })}
      {model.contextWindow ? <Pill>{formatNumber(model.contextWindow)} Kontext</Pill> : null}
    </div>
  );
}

function ModelRow({ model, blocked }: { model: ModelRecord; blocked: string | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (which: ModelTestId[] | undefined, label: string) => {
    setBusy(label);
    try {
      const results = await testModel(model, which);
      const failed = results.filter((item) => !item.ok && !item.skipped);
      toast(failed.length ? `${model.label}: ${failed.map((item) => TEST_LABEL[item.id]).join(', ')} nicht bestanden` : `${model.label}: alle Tests bestanden`, failed.length ? 'error' : 'success');
    } catch (error) { toast(errorMessage(error), 'error'); }
    finally { setBusy(null); }
  };
  const template = providerTemplate(providers.value.find((item) => item.id === model.providerId)?.templateId ?? model.providerId);
  const tests = Object.entries(model.tests ?? {}) as Array<[ModelTestId, NonNullable<ModelRecord['tests']>[ModelTestId]]>;
  return (
    <article class={`model-row ${model.enabled ? '' : 'off'} ${model.stale ? 'stale' : ''}`}>
      <div class="model-row-main">
        <div class="model-row-head"><strong class="clamp1">{model.label}</strong>{model.stale ? <Pill tone="amber">nicht mehr gelistet</Pill> : null}{blocked ? <Pill tone="amber" dot>gesperrt</Pill> : null}</div>
        <small class="muted clamp1">{template?.label ?? model.providerId} · {model.modelId}</small>
        <CapBadges model={model} />
        {tests.length ? <div class="test-row">{tests.map(([id, result]) => <span key={id} class={`test-chip ${result!.ok ? 'ok' : 'bad'}`} title={`${result!.message} · ${relTime(result!.at)} · ${result!.where === 'runner' ? 'im Worker' : 'im Browser'}`}><Icon name={result!.ok ? 'check' : 'close'} size={11} />{TEST_LABEL[id]}{result!.ms ? ` ${result!.ms} ms` : ''}</span>)}</div> : <small class="muted">Noch nicht getestet.</small>}
        {blocked ? <small class="text-amber">{blocked}</small> : null}
      </div>
      <div class="model-row-actions">
        <Toggle checked={model.enabled} onChange={(value) => void db.value!.update(`models/${modelDocId(model.id)}`, { enabled: value })} label="" />
        <Button size="sm" loading={busy === 'quick'} disabled={Boolean(busy)} onClick={() => void run(['text', 'tools'], 'quick')}>Schnelltest</Button>
        <Button size="sm" variant="ghost" loading={busy === 'full'} disabled={Boolean(busy)} onClick={() => void run(undefined, 'full')}>Alle Tests</Button>
      </div>
    </article>
  );
}

function SaveCollectionSheet({ open, onClose, filter, members }: { open: boolean; onClose: () => void; filter: ModelFilter; members: string[] }) {
  const [name, setName] = useState(''); const [description, setDescription] = useState(''); const [mode, setMode] = useState<'dynamic' | 'static'>('dynamic');
  return (
    <Sheet open={open} title="Als Sammlung speichern" onClose={onClose}>
      <p class="muted small">Filter: {describeFilter(filter)} · aktuell {members.length} Modelle</p>
      <Field label="Name"><input value={name} placeholder="z. B. Meine Coding-Modelle" onInput={(event) => setName((event.target as HTMLInputElement).value)} /></Field>
      <Field label="Beschreibung (optional)"><input value={description} onInput={(event) => setDescription((event.target as HTMLInputElement).value)} /></Field>
      <div class="segmented" role="radiogroup" aria-label="Art der Sammlung">
        <button type="button" role="radio" aria-checked={mode === 'dynamic'} class={mode === 'dynamic' ? 'active' : ''} onClick={() => setMode('dynamic')}>Dynamisch</button>
        <button type="button" role="radio" aria-checked={mode === 'static'} class={mode === 'static' ? 'active' : ''} onClick={() => setMode('static')}>Statisch</button>
      </div>
      <p class="muted small">{mode === 'dynamic' ? 'Neue passende Modelle kommen automatisch hinzu, nicht mehr passende fallen heraus.' : 'Speichert genau diese Modelle. Du kannst später einzelne hinzufügen oder entfernen.'}</p>
      <div class="sheet-actions"><Button variant="primary" icon="check" disabled={!name.trim()} onClick={() => void createCollection({ name, description, mode, filter, members }).then(() => { toast(`Sammlung „${name}“ gespeichert.`, 'success'); setName(''); setDescription(''); onClose(); })}>Speichern</Button></div>
    </Sheet>
  );
}

/** Alle registrierten Modelle mit kombinierbaren Filtern, Tests und Sammlungs-Export. */
export function MyModels() {
  const [filter, setFilter] = useState<ModelFilter>({});
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState<string | null>(null);
  const book = useMemo(() => new HealthBook(providerHealth.value), [providerHealth.value]);
  const blocked = (providerId: string, key: string) => book.blocked(providerId, key);
  const list = useMemo(() => filterModels(models.value, filter, { providers: providers.value, blocked }).sort((a, b) => Number(Boolean(b.lastTest?.ok)) - Number(Boolean(a.lastTest?.ok)) || b.qualityTier - a.qualityTier || a.label.localeCompare(b.label)), [models.value, filter, book]);
  const toggleCap = (cap: ModelCapability) => setFilter({ ...filter, caps: filter.caps?.includes(cap) ? filter.caps.filter((item) => item !== cap) : [...(filter.caps ?? []), cap] });
  const flag = (key: 'freeOnly' | 'noCard' | 'testedOnly' | 'reachableOnly' | 'testedOk', label: string) => <button type="button" class={`chip ${filter[key] ? 'active' : ''}`} aria-pressed={Boolean(filter[key])} onClick={() => setFilter({ ...filter, [key]: !filter[key] })}>{label}</button>;
  const providerIds = [...new Set(models.value.map((model) => model.providerId))];
  const sync = async () => {
    setSyncing('Synchronisiere …');
    try { const reports = await syncModelCatalog((text) => setSyncing(text)); toast(reports.map((report) => `${report.provider}: ${report.error ?? `+${report.added} neu, ${report.updated} aktualisiert${report.stale ? `, ${report.stale} veraltet` : ''}`}`).join(' · ') || 'Keine Anbieter eingerichtet.', 'success'); }
    catch (error) { toast(errorMessage(error), 'error'); } finally { setSyncing(null); }
  };
  return (
    <div class="model-library">
      <div class="library-actions">
        <Button icon="repeat" loading={Boolean(syncing)} onClick={() => void sync()}>{syncing ?? 'Katalog synchronisieren'}</Button>
        <Button icon="layers" variant="primary" disabled={!list.length} onClick={() => setSaving(true)}>Als Sammlung speichern</Button>
        {effectiveSettings.value.github?.installedAt && providers.value.length ? <select aria-label="Im Worker synchronisieren und testen" value="" onChange={(event) => { const id = (event.target as HTMLSelectElement).value; if (id) void testProviderInWorker(id).then(() => toast('Worker angefordert – Ergebnisse erscheinen in 1–3 Minuten bei den Modellen.', 'success'), (error) => toast(errorMessage(error), 'error')); }}><option value="">Im Worker testen …</option>{providers.value.filter((item) => item.enabled).map((item) => <option key={item.id} value={item.id}>{providerTemplate(item.templateId)?.label ?? item.id}</option>)}</select> : null}
        {effectiveSettings.value.modelSyncAt ? <small class="muted">Zuletzt synchronisiert {relTime(effectiveSettings.value.modelSyncAt)}</small> : null}
      </div>
      <div class="hub-filters">
        <div class="search-box"><Icon name="search" size={16} /><input type="search" placeholder="Name, Anbieter, Modell-ID" value={filter.query ?? ''} onInput={(event) => setFilter({ ...filter, query: (event.target as HTMLInputElement).value })} aria-label="Modelle filtern" /></div>
        <div class="chip-row">{flag('freeOnly', 'kostenlos')}{flag('noCard', 'ohne Kreditkarte')}{flag('reachableOnly', 'erreichbar')}{flag('testedOk', 'Test bestanden')}{flag('testedOnly', 'nur getestete Fähigkeiten')}</div>
        <div class="chip-row">{FILTER_CAPS.map((cap) => <button type="button" key={cap} class={`chip ${filter.caps?.includes(cap) ? 'active' : ''}`} aria-pressed={Boolean(filter.caps?.includes(cap))} onClick={() => toggleCap(cap)}>{CAP_LABEL[cap]}</button>)}</div>
        <div class="chip-row">
          <select value={filter.minContext ?? 0} onChange={(event) => setFilter({ ...filter, minContext: Number((event.target as HTMLSelectElement).value) || null })} aria-label="Mindestkontext"><option value={0}>Kontext: alle</option><option value={32000}>≥ 32K</option><option value={64000}>≥ 64K</option><option value={128000}>≥ 128K</option><option value={1000000}>≥ 1M</option></select>
          <select value={filter.minSpeed ?? 0} onChange={(event) => setFilter({ ...filter, minSpeed: Number((event.target as HTMLSelectElement).value) || null })} aria-label="Geschwindigkeit"><option value={0}>Tempo: alle</option><option value={4}>schnell</option></select>
          <select value={filter.providers?.[0] ?? ''} onChange={(event) => setFilter({ ...filter, providers: (event.target as HTMLSelectElement).value ? [(event.target as HTMLSelectElement).value] : [] })} aria-label="Anbieter"><option value="">Alle Anbieter</option>{providerIds.map((id) => <option key={id} value={id}>{providerTemplate(providers.value.find((item) => item.id === id)?.templateId ?? id)?.label ?? id}</option>)}</select>
        </div>
      </div>
      <p class="muted small">{list.length} von {models.value.length} Modellen · {describeFilter(filter)} · ✓ getestet, ≈ Schätzung</p>
      {list.length ? <VirtualList items={list} rowHeight={150} height={Math.min(900, typeof window !== 'undefined' ? window.innerHeight - 300 : 600)} render={(model) => <ModelRow key={model.id} model={model} blocked={blocked(model.providerId, model.id)} />} />
        : <Empty icon="cube" title={models.value.length ? 'Keine Treffer' : 'Noch keine Modelle'}>{models.value.length ? 'Filter lockern oder Katalog synchronisieren.' : 'Richte einen kostenlosen Anbieter ein (Einrichtung → KI-Provider) und synchronisiere den Katalog.'}</Empty>}
      <SaveCollectionSheet open={saving} onClose={() => setSaving(false)} filter={filter} members={list.map((model) => model.id)} />
    </div>
  );
}

function CollectionEditor({ collection, onClose }: { collection: ModelCollection; onClose: () => void }) {
  const [name, setName] = useState(collection.name); const [description, setDescription] = useState(collection.description);
  const members = resolveCollection(collection, models.value, { providers: providers.value, blocked: healthBlocked() });
  const [addKey, setAddKey] = useState('');
  const candidates = models.value.filter((model) => !members.some((member) => member.id === model.id));
  return (
    <div class="stack">
      <Field label="Name"><input value={name} onInput={(event) => setName((event.target as HTMLInputElement).value)} /></Field>
      <Field label="Beschreibung"><input value={description} onInput={(event) => setDescription((event.target as HTMLInputElement).value)} /></Field>
      <div class="segmented" role="radiogroup" aria-label="Art">
        {(['dynamic', 'static'] as const).map((mode) => <button type="button" key={mode} role="radio" aria-checked={collection.mode === mode} class={collection.mode === mode ? 'active' : ''} onClick={() => void updateCollection(collection.id, mode === 'static' ? { mode, include: [...new Set([...collection.include, ...members.map((model) => model.id)])] } : { mode })}>{mode === 'dynamic' ? 'Dynamisch' : 'Statisch'}</button>)}
      </div>
      {collection.mode === 'dynamic' ? <p class="muted small">Filter: {describeFilter(collection.filter)}</p> : null}
      <h3 class="small">Modelle ({members.length})</h3>
      <ul class="member-list">{members.map((model) => <li key={model.id}><span class="clamp1">{model.label}</span><small class="muted">{model.providerId}</small><button type="button" class="link small" onClick={() => void updateCollection(collection.id, { exclude: [...collection.exclude, model.id], include: collection.include.filter((key) => key !== model.id) })}>Entfernen</button></li>)}</ul>
      <div class="row-wrap"><select value={addKey} onChange={(event) => setAddKey((event.target as HTMLSelectElement).value)} aria-label="Modell hinzufügen"><option value="">Modell hinzufügen …</option>{candidates.slice(0, 300).map((model) => <option key={model.id} value={model.id}>{model.label} · {model.providerId}</option>)}</select><Button size="sm" disabled={!addKey} onClick={() => void updateCollection(collection.id, { include: [...collection.include, addKey], exclude: collection.exclude.filter((key) => key !== addKey) }).then(() => setAddKey(''))}>Hinzufügen</Button></div>
      <div class="sheet-actions"><Button variant="primary" onClick={() => void updateCollection(collection.id, { name: name.trim() || collection.name, description }).then(onClose)}>Fertig</Button></div>
    </div>
  );
}

/** Sammlungen: Vorlagen per Klick, eigene Sammlungen, Agentengruppen, aktive Sperren. */
export function CollectionsPanel() {
  const [editing, setEditing] = useState<ModelCollection | null>(null);
  const [importing, setImporting] = useState(false);
  const [importText, setImportText] = useState('');
  const { ask, dialog } = useConfirm();
  const list = [...(collections.value?.items ?? [])].sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt.localeCompare(a.updatedAt));
  const context = { providers: providers.value, blocked: healthBlocked() };
  const groups = effectiveSettings.value.agentGroups ?? {};
  const book = new HealthBook(providerHealth.value);
  const active = book.active();
  return (
    <div class="collections">
      <section>
        <h2 class="section-title">Mit einem Klick anlegen</h2>
        <div class="preset-row">{COLLECTION_PRESETS.map((preset) => {
          const count = filterModels(models.value, preset.filter, context).length;
          return <button type="button" key={preset.name} class="preset" onClick={() => void createCollection({ name: preset.name, description: preset.description, mode: 'dynamic', filter: preset.filter }).then(() => toast(`„${preset.name}“ angelegt (${count} Modelle, dynamisch).`, 'success'))}><strong>{preset.name}</strong><small>{count} Modelle</small></button>;
        })}</div>
      </section>
      <section>
        <div class="row-between"><h2 class="section-title">Deine Sammlungen</h2><div class="row-wrap"><Button size="sm" variant="ghost" icon="download" disabled={!list.length} onClick={() => { const blob = new Blob([exportAll()], { type: 'application/json' }); const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'agentix-sammlungen.json'; link.click(); }}>Exportieren</Button><Button size="sm" variant="ghost" icon="plus" onClick={() => setImporting(true)}>Importieren</Button></div></div>
        {list.length ? <div class="collection-grid">{list.map((collection) => {
          const members = resolveCollection(collection, models.value, context);
          const usedBy = AGENT_ROLES.filter((role) => groups[role] === collection.id);
          return (
            <article class="collection-card" key={collection.id}>
              <header><button type="button" class={`fav ${collection.favorite ? 'on' : ''}`} aria-label={collection.favorite ? 'Favorit entfernen' : 'Als Favorit markieren'} onClick={() => void updateCollection(collection.id, { favorite: !collection.favorite })}>★</button><strong class="clamp1">{collection.name}</strong><Pill tone={collection.mode === 'dynamic' ? 'violet' : undefined}>{collection.mode === 'dynamic' ? 'dynamisch' : 'statisch'}</Pill></header>
              {collection.description ? <p class="muted small clamp2">{collection.description}</p> : null}
              <small class="muted">{members.length} Modelle{collection.mode === 'dynamic' ? ` · ${describeFilter(collection.filter)}` : ''}</small>
              <div class="member-preview">{members.slice(0, 5).map((model) => <span key={model.id} class="clamp1">{model.label.split('/').pop()}</span>)}{members.length > 5 ? <span class="muted">+{members.length - 5}</span> : null}</div>
              {usedBy.length ? <small class="muted">Verwendet für: {usedBy.map((role) => ROLE_LABEL[role]).join(', ')}</small> : null}
              <div class="row-wrap">
                <Button size="sm" onClick={() => setEditing(collection)}>Bearbeiten</Button>
                <Button size="sm" variant="ghost" onClick={() => void setAgentGroup('main', collection.id, groups).then(() => toast(`„${collection.name}“ ist jetzt die Modellgruppe des Hauptagenten.`, 'success'))}>Für Agenten aktivieren</Button>
                <Button size="sm" variant="ghost" onClick={() => void duplicateCollection(collection.id)}>Duplizieren</Button>
                <Button size="sm" variant="ghost" icon="trash" onClick={async () => { if (await ask('Sammlung löschen?', `„${collection.name}“ wird gelöscht. Die Modelle bleiben im Verzeichnis.`, 'Löschen', true)) await deleteCollection(collection.id); }}>Löschen</Button>
              </div>
            </article>
          );
        })}</div> : <Empty icon="layers" title="Noch keine Sammlungen">Lege oben eine Vorlage an oder speichere unter „Meine Modelle“ einen Filter.</Empty>}
      </section>
      <Card title="Modellgruppen für Agenten">
        <p class="muted small">Jede Rolle nutzt zuerst ihre Sammlung, dann die Fallback-Sammlung, dann alle kostenlosen Modelle. Kostenpflichtige Modelle werden nie automatisch gewählt.</p>
        <div class="group-grid">{AGENT_ROLES.map((role) => (
          <label class="field" key={role}><span class="field-label">{ROLE_LABEL[role]}</span>
            <select value={groups[role] ?? ''} onChange={(event) => void setAgentGroup(role, (event.target as HTMLSelectElement).value || null, groups)} aria-label={`Modellgruppe ${ROLE_LABEL[role]}`}>
              <option value="">Automatisch (alle kostenlosen)</option>{list.map((collection) => <option key={collection.id} value={collection.id}>{collection.name}</option>)}
            </select>
          </label>
        ))}</div>
      </Card>
      <Card title={`Gesperrte Anbieter und Modelle (${active.length})`}>
        {active.length ? <ul class="block-list">{active.map(([key, entry]) => <li key={key}><strong class="clamp1">{key.replace(/^[pm]_/, '').replace(/__/g, ' · ')}</strong><small class="muted">{entry.reason} · bis {new Date(entry.until!).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {entry.failures}× in Folge</small>{entry.userAction ? <small class="text-amber">{entry.userAction}</small> : null}</li>)}</ul>
          : <p class="muted small">Keine aktiven Sperren. Bei Limits oder Ausfällen sperrt Agentix das betroffene Modell bzw. den Anbieter vorübergehend und weicht automatisch aus.</p>}
      </Card>
      <Sheet open={Boolean(editing)} title={editing?.name ?? ''} onClose={() => setEditing(null)} wide>{editing ? <CollectionEditor collection={(collections.value?.items ?? []).find((item) => item.id === editing.id) ?? editing} onClose={() => setEditing(null)} /> : null}</Sheet>
      <Sheet open={importing} title="Sammlungen importieren" onClose={() => setImporting(false)}>
        <Field label="Inhalt der Exportdatei (JSON)"><textarea rows={8} value={importText} onInput={(event) => setImportText((event.target as HTMLTextAreaElement).value)} /></Field>
        <div class="sheet-actions"><Button variant="primary" disabled={!importText.trim()} onClick={() => void importFromText(importText).then((count) => { toast(`${count} Sammlungen importiert.`, 'success'); setImportText(''); setImporting(false); }, (error) => toast(errorMessage(error), 'error'))}>Importieren</Button></div>
      </Sheet>
      {dialog}
    </div>
  );
}
