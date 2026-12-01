import { useEffect, useState } from 'preact/hooks';
import { openRouterKeyStatus } from '../../core/providers/chat';
import { providerTemplate } from '../../core/providers/registry';
import { combineRuntime, formatRange } from '../../core/resources/forecast';
import type { ResourceSnapshot } from '../../core/resources/model';
import { workerSnapshots } from '../../core/resources/worker';
import { progressOf } from '../../core/tasks';
import type { TaskNode } from '../../core/types';
import { errorMessage, formatBytes, formatDuration, formatNumber } from '../../core/util';
import { relTime, useNow, useQuery } from '../hooks';
import { effectiveSettings, models, providers, quota, resources, runs, secrets, usage, workerRuntimeToday, workers } from '../state';
import { Icon } from '../ui/icons';
import { Card, Empty, Meter, PageHeader, Pill, QualityBadge } from '../ui/primitives';

function useModelSnapshots() {
  const [map, setMap] = useState<Record<string, ResourceSnapshot[]>>({});
  useEffect(() => {
    let alive = true;
    const keys = new Set([...usage.value.map((row) => `${row.providerId}::${row.model}`), ...models.value.filter((model) => model.enabled).slice(0, 30).map((model) => model.id)]);
    void Promise.all([...keys].map(async (key) => { const [providerId, model] = [key.slice(0, key.indexOf('::')), key.slice(key.indexOf('::') + 2)]; return [key, await resources.snapshots(providerId, model, undefined, true).catch(() => [])] as const; })).then((entries) => { if (alive) setMap(Object.fromEntries(entries)); });
    return () => { alive = false; };
  }, [usage.value, models.value.length]);
  return map;
}

function SnapshotRow({ snapshot, now }: { snapshot: ResourceSnapshot; now: number }) {
  return (
    <div class={`snap snap-${snapshot.status}`}>
      <div class="snap-top"><span>{snapshot.label}</span><QualityBadge quality={snapshot.quality} /></div>
      <div class="snap-values"><strong>{snapshot.limit != null ? `${formatNumber(snapshot.used)} / ${formatNumber(snapshot.limit)}` : `${formatNumber(snapshot.used)} genutzt`}</strong><span>{snapshot.remaining != null ? `${formatNumber(snapshot.remaining)} übrig` : 'Rest: UNKNOWN'}</span></div>
      <Meter ratio={snapshot.ratio} label={snapshot.label} />
      <small class="muted">{snapshot.resetAt ? `Reset ${relTime(snapshot.resetAt, now)} (${snapshot.resetKind === 'rolling' ? 'rollierend' : snapshot.resetKind === 'provider' ? 'laut Anbieter' : snapshot.resetKind})` : snapshot.resetKind === 'rolling' ? 'rollierendes 24-h-Fenster (Reset-Zeitpunkt nicht dokumentiert)' : 'Reset: UNKNOWN'} · {snapshot.source}</small>
      {snapshot.forecast?.timeToLimitMs ? <small>Prognose bis zum Limit: {formatRange(snapshot.forecast.timeToLimitMs, formatDuration)} <span class="muted">({snapshot.forecast.basis})</span></small> : snapshot.forecast ? <small class="muted">Prognose: {snapshot.forecast.quality === 'UNKNOWN' ? 'UNKNOWN' : '–'} – {snapshot.forecast.basis}</small> : null}
    </div>
  );
}

function ProviderCards({ snapshots, now }: { snapshots: Record<string, ResourceSnapshot[]>; now: number }) {
  const [status, setStatus] = useState<Record<string, string>>({});
  useEffect(() => {
    const key = secrets.value?.OPENROUTER_API_KEY;
    if (key && providers.value.some((provider) => provider.templateId === 'openrouter')) void openRouterKeyStatus(key).then((data) => setStatus((prev) => ({ ...prev, openrouter: `Konto laut OpenRouter (/api/v1/key): ${data.isFreeTier ? 'Free-Tier (kein Guthaben gekauft)' : 'Guthaben gekauft'} · Verbrauch ${data.usage ?? 'UNKNOWN'} $ · Limit ${data.limit ?? 'keins'}` })), (error) => setStatus((prev) => ({ ...prev, openrouter: `Status nicht abrufbar: ${errorMessage(error)}` })));
  }, [secrets.value?.OPENROUTER_API_KEY]);
  if (!providers.value.length) return <Empty icon="cloud" title="Keine Provider eingerichtet">Unter Einrichtung → KI-Provider kostenlose Anbieter hinzufügen.</Empty>;
  return (
    <div class="provider-cards">
      {providers.value.map((provider) => {
        const template = providerTemplate(provider.templateId);
        const rows = usage.value.filter((row) => row.providerId === provider.id);
        const requests = rows.reduce((sum, row) => sum + row.requests, 0);
        const tokens = rows.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0);
        const limited = rows.filter((row) => row.blockedUntil && Date.parse(row.blockedUntil) > now);
        const modelSnaps = Object.entries(snapshots).filter(([key]) => key.startsWith(`${provider.id}::`));
        const worst = modelSnaps.flatMap(([, list]) => list).reduce<number | null>((max, snap) => (snap.ratio != null ? Math.max(max ?? 0, snap.ratio) : max), null);
        return (
          <Card key={provider.id} class="provider-card" title={<span>{provider.label}</span>} actions={<Pill tone={!provider.enabled ? 'neutral' : limited.length ? 'red' : provider.freeConfirmed || template?.id === 'openrouter' || template?.local ? 'green' : 'amber'} dot>{!provider.enabled ? 'deaktiviert' : limited.length ? 'limitiert' : provider.lastTest?.ok ? 'verbunden' : provider.lastTest ? 'Test fehlgeschlagen' : 'ungetestet'}</Pill>}>
            <dl class="kv small">
              <dt>Kostenmodell</dt><dd>{template?.defaultCostClass === 'paid' ? 'kostenpflichtig (blockiert)' : template?.freeTierSummary}</dd>
              <dt>Kontingent</dt><dd>{template?.limits.length ? template.limits.map((limit) => `${limit.value} ${limit.metric === 'requests' ? 'Anfr.' : 'Tok.'}/${limit.window === 'day' ? 'Tag' : limit.window === 'minute' ? 'Min.' : 'Anfrage'}${limit.tier ? ` (${limit.tier})` : ''}`).join(' · ') : 'UNKNOWN (nicht dokumentiert)'}</dd>
              <dt>Verbrauch heute</dt><dd>{formatNumber(requests)} Anfragen · {formatNumber(tokens)} Tokens <QualityBadge quality="DIRECTLY_MEASURED" /></dd>
              <dt>Verbleibend</dt><dd>{worst == null ? 'UNKNOWN' : <Meter ratio={worst} />}</dd>
              <dt>Reset</dt><dd>{template?.dailyResetTimeZone ? `täglich (${template.dailyResetTimeZone})` : 'nicht dokumentiert – rollierend gemessen'}</dd>
              <dt>Letzte Aktualisierung</dt><dd>{rows.map((row) => row.lastAt).filter(Boolean).sort().at(-1) ? relTime(rows.map((row) => row.lastAt!).filter(Boolean).sort().at(-1)!, now) : '–'}</dd>
              {template?.limitsVerifiedAt ? <><dt>Datenstand Doku</dt><dd>{template.limitsVerifiedAt}</dd></> : null}
            </dl>
            {status[provider.templateId] ? <p class="small">{status[provider.templateId]} <QualityBadge quality="PROVIDER_CONFIRMED" /></p> : null}
            {limited.map((row) => <p key={row.id} class="run-note error small"><Icon name="alert" size={13} /> {row.model}: gesperrt bis {new Date(row.blockedUntil!).toLocaleTimeString('de-DE')} (HTTP 429)</p>)}
          </Card>
        );
      })}
    </div>
  );
}

function RunForecast({ runId, now }: { runId: string; now: number }) {
  const run = runs.value.find((item) => item.id === runId)!;
  const tasks = useQuery<TaskNode>(`runs/${runId}/tasks`) ?? [];
  const progress = progressOf(tasks, tasks.find((task) => task.parentId === null)?.id ?? null);
  const worker = workers.value.find((item) => item.id === run.lease?.workerId);
  const session = worker ? workerSnapshots(worker, now, effectiveSettings.value.resourceProtection.thresholds).find((snap) => snap.type === 'worker-session') : null;
  const elapsed = run.startedAt ? now - Date.parse(run.startedAt) : null;
  const perTask = progress.done && elapsed ? elapsed / progress.done : null;
  const remainingTasks = progress.total - progress.done;
  const taskRange = perTask && remainingTasks ? { low: perTask * remainingTasks * 0.6, high: perTask * remainingTasks * 1.6 } : null;
  const sessionRange = session?.remaining != null ? { low: session.remaining, high: session.remaining } : null;
  const runtime = combineRuntime([sessionRange]);
  const risk = !worker ? 'kein Worker aktiv' : session?.remaining != null && taskRange && taskRange.low > session.remaining ? 'hoch – Arbeit wird über mehrere Sitzungen fortgesetzt (Checkpoint + Nachfolger)' : 'gering';
  return (
    <div class="forecast">
      <strong class="clamp1">{run.title}</strong>
      <dl class="kv small">
        <dt>Fortschritt</dt><dd>{progress.total ? `${progress.done}/${progress.total} Aufgaben` : 'noch kein Plan'}</dd>
        <dt>Geschätzte Restarbeitszeit</dt><dd>{taskRange ? `${formatRange(taskRange, formatDuration)} (aus bisheriger Dauer je Aufgabe)` : 'UNKNOWN (zu wenige abgeschlossene Aufgaben)'}</dd>
        <dt>Verfügbare Worker-Zeit</dt><dd>{runtime ? formatRange(runtime, formatDuration) : 'UNKNOWN'}</dd>
        <dt>Unterbrechungsrisiko</dt><dd>{risk}</dd>
        <dt>Empfehlung</dt><dd>{run.status === 'waiting' ? run.waitingReason ?? 'wartet auf Ressource' : run.status === 'paused' ? 'Fortsetzen, sobald Kontingente zurückgesetzt sind' : 'keine Aktion nötig'}</dd>
      </dl>
    </div>
  );
}

export function ResourcesView() {
  const now = useNow(5000);
  const snapshots = useModelSnapshots();
  const settings = effectiveSettings.value;
  const thresholds = settings.resourceProtection.thresholds;
  const onlineWorkers = workers.value.filter((worker) => worker.status !== 'offline' && now - Date.parse(worker.heartbeatAt) < 5 * 60_000);
  const activeRuns = runs.value.filter((run) => ['running', 'waiting', 'ready'].includes(run.status));
  const critical = Object.values(snapshots).flat().filter((snap) => ['critical', 'blocked', 'exhausted'].includes(snap.status));
  const sessionRemaining = onlineWorkers.map((worker) => workerSnapshots(worker, now, thresholds).find((snap) => snap.type === 'worker-session')?.remaining).filter((value): value is number => value != null);
  const runtimeBudget = settings.workerBudget.maxRuntimeMinPerDay * 60_000;
  const resets = Object.entries(snapshots).flatMap(([key, list]) => list.filter((snap) => snap.resetAt).map((snap) => ({ key, snap }))).sort((a, b) => a.snap.resetAt!.localeCompare(b.snap.resetAt!)).slice(0, 8);
  return (
    <div class="content">
      <PageHeader eyebrow="Live-Monitoring" title="Ressourcen">Kontingente, Worker und Prognosen. Werte ohne Anbieterquelle sind als Schätzung markiert; fehlende Daten erscheinen als UNKNOWN.</PageHeader>
      <div class="stat-grid">
        <div class="stat"><small>Aktive Provider</small><strong>{providers.value.filter((provider) => provider.enabled).length}</strong></div>
        <div class="stat"><small>Worker online</small><strong>{onlineWorkers.length}</strong></div>
        <div class="stat"><small>Aktive Modelle</small><strong>{models.value.filter((model) => model.enabled).length}</strong></div>
        <div class="stat"><small>Aktive Aufträge</small><strong>{activeRuns.length}</strong></div>
        <div class={`stat ${critical.length ? 'stat-warn' : ''}`}><small>Kritische Limits</small><strong>{critical.length}</strong></div>
        <div class="stat"><small>Worker-Zeit dieser Sitzung</small><strong>{sessionRemaining.length ? `noch ${formatDuration(Math.max(...sessionRemaining))}` : 'kein Worker'}</strong></div>
      </div>

      <Card title="Kostenlose Plattform-Kontingente">
        <div class="snap-grid">
          <div class="snap"><div class="snap-top"><span>Firestore Writes heute (Worker)</span><QualityBadge quality={quota.value ? 'DIRECTLY_MEASURED' : 'UNKNOWN'} /></div><div class="snap-values"><strong>{quota.value ? `${formatNumber(quota.value.writes)} / 20.000` : 'UNKNOWN'}</strong></div><Meter ratio={quota.value ? quota.value.writes / 20_000 : null} /><small class="muted">Spark-Limit laut Doku; Reset Mitternacht Pacific Time · nur Worker-Zugriffe gezählt (Browser nicht)</small></div>
          <div class="snap"><div class="snap-top"><span>Firestore Reads heute (Worker)</span><QualityBadge quality={quota.value ? 'DIRECTLY_MEASURED' : 'UNKNOWN'} /></div><div class="snap-values"><strong>{quota.value ? `${formatNumber(quota.value.reads)} / 50.000` : 'UNKNOWN'}</strong></div><Meter ratio={quota.value ? quota.value.reads / 50_000 : null} /><small class="muted">Spark-Limit laut Doku</small></div>
          <div class="snap"><div class="snap-top"><span>Worker-Laufzeit heute</span><QualityBadge quality={workerRuntimeToday.value != null ? 'DIRECTLY_MEASURED' : 'UNKNOWN'} /></div><div class="snap-values"><strong>{workerRuntimeToday.value != null ? `${formatDuration(workerRuntimeToday.value)} / ${formatDuration(runtimeBudget)}` : 'UNKNOWN'}</strong></div><Meter ratio={workerRuntimeToday.value != null ? workerRuntimeToday.value / runtimeBudget : null} /><small class="muted">Eigenes Tagesbudget (Einstellungen) · abgeschlossene Sitzungen</small></div>
          <div class="snap"><div class="snap-top"><span>GitHub-Actions-Minuten</span><QualityBadge quality="UNKNOWN" /></div><div class="snap-values"><strong>{settings.github?.private ? '2.000 min/Monat (Free-Plan, privat)' : settings.github ? 'öffentlich: Standard-Runner kostenlos' : 'kein Repository'}</strong></div><small class="muted">Restminuten privater Repos sind über die verwendete Token-Berechtigung nicht abrufbar → UNKNOWN.</small></div>
        </div>
      </Card>

      <Card title="Provider"><ProviderCards snapshots={snapshots} now={now} /></Card>

      <Card title="Modelle">
        {Object.keys(snapshots).length ? <div class="model-snaps">{Object.entries(snapshots).map(([key, list]) => {
          const row = usage.value.find((item) => `${item.providerId}::${item.model}` === key);
          return (
            <div key={key} class="model-snap">
              <div class="row-between"><strong class="clamp1">{key.split('::')[1]}</strong><span class="muted small">{key.split('::')[0]}</span></div>
              <small class="muted">{row ? `${formatNumber(row.inputTokens)} Input · ${formatNumber(row.outputTokens)} Output · ${formatNumber(row.cachedTokens)} gecacht · ${formatNumber(row.reasoningTokens)} Reasoning · zuletzt ${relTime(row.lastAt, now)}` : 'heute nicht genutzt'}</small>
              <div class="snap-grid">{list.map((snap) => <SnapshotRow key={snap.resourceId} snapshot={snap} now={now} />)}</div>
            </div>
          );
        })}</div> : <p class="muted">Noch keine Modellnutzung.</p>}
      </Card>

      <Card title="Worker">
        {workers.value.length ? workers.value.slice(0, 8).map((worker) => {
          const snaps = workerSnapshots(worker, now, thresholds);
          const online = worker.status !== 'offline' && now - Date.parse(worker.heartbeatAt) < 5 * 60_000;
          return (
            <div key={worker.id} class="worker-row">
              <div class="row-between"><div><strong>{worker.label}</strong><small class="muted"> · Start {relTime(worker.startedAt, now)} · Heartbeat {relTime(worker.heartbeatAt, now)}</small></div><Pill tone={online ? 'green' : 'neutral'} dot>{online ? (worker.status === 'stopping' ? 'beendet sich' : 'online') : 'offline'}</Pill></div>
              {online ? <div class="snap-grid">{snaps.map((snap) => <div key={snap.resourceId} class="snap"><div class="snap-top"><span>{snap.label}</span><QualityBadge quality={snap.quality} /></div><strong>{snap.type === 'worker-session' ? (snap.remaining != null ? `noch ${formatDuration(snap.remaining)} · läuft ${formatDuration(snap.used)}` : `läuft ${formatDuration(snap.used)} · Grenze UNKNOWN`) : snap.type === 'gpu' ? snap.source : snap.type === 'cpu' ? `${snap.used?.toFixed(2)} Last / ${snap.limit} Kerne` : `${formatBytes(snap.remaining)} frei / ${formatBytes(snap.limit)}`}</strong>{snap.ratio != null ? <Meter ratio={snap.ratio} /> : null}</div>)}</div> : null}
              {worker.links.runUrl ? <a class="link small" href={worker.links.runUrl} target="_blank" rel="noopener noreferrer">Lauf öffnen <Icon name="external" size={12} /></a> : null}
            </div>
          );
        }) : <Empty icon="cloud" title="Noch kein Worker gestartet" />}
      </Card>

      <div class="grid2">
        <Card title="Limit-Resets">
          {resets.length ? resets.map(({ key, snap }) => <div class="res-row" key={snap.resourceId}><span>{key.split('::')[1]} · {snap.label}</span><strong>{relTime(snap.resetAt!, now)}</strong><QualityBadge quality={snap.resetReliability} /></div>) : <p class="muted small">Keine bekannten Reset-Zeitpunkte. Viele Anbieter dokumentieren sie nicht; Agentix leitet sie nicht aus Annahmen ab.</p>}
          <p class="muted small">Firestore: täglich Mitternacht America/Los_Angeles (dokumentiert).</p>
        </Card>
        <Card title="Taskprognose">
          {activeRuns.length ? activeRuns.slice(0, 4).map((run) => <RunForecast key={run.id} runId={run.id} now={now} />) : <p class="muted small">Keine aktiven Aufträge.</p>}
        </Card>
      </div>
    </div>
  );
}
