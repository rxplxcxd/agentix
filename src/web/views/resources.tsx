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
import { effectiveSettings, models, providerHealth, providers, quota, resources, runs, secrets, usage, workerRuntimeToday, workers } from '../state';
import { HealthBook } from '../../core/providers/health';
import { Icon } from '../ui/icons';
import { Card, Empty, Meter, PageHeader, Pill, QualityBadge } from '../ui/primitives';

function useModelSnapshots() {
  const [map, setMap] = useState<Record<string, ResourceSnapshot[]>>({});
  useEffect(() => {
    let alive = true;
    const keys = new Set([...usage.value.map((row) => `${row.providerId}::${row.model}`), ...models.value.filter((model) => model.enabled && !model.stale).slice(0, 120).map((model) => model.id)]);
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
      {snapshot.forecast?.timeToLimitMs ? <small>Prognose bis zum Limit: {formatRange(snapshot.forecast.timeToLimitMs, formatDuration)} <span class="muted">({snapshot.forecast.basis})</span></small> : snapshot.forecast ? <small class="muted">Prognose: {snapshot.forecast.quality === 'UNKNOWN' ? 'unbekannt' : '–'} – {snapshot.forecast.basis}</small> : null}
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
        <dt>Verfügbare Worker-Zeit</dt><dd>{runtime ? formatRange(runtime, formatDuration) : 'unbekannt'}</dd>
        <dt>Unterbrechungsrisiko</dt><dd>{risk}</dd>
        <dt>Empfehlung</dt><dd>{run.status === 'waiting' ? run.waitingReason ?? 'wartet auf Ressource' : run.status === 'paused' ? 'Fortsetzen, sobald Kontingente zurückgesetzt sind' : 'keine Aktion nötig'}</dd>
      </dl>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Übersicht: zuerst die Antwort auf „Wer kann gerade arbeiten, was ist limitiert und wann wird es wieder frei?“,
// danach Details auf Wunsch. Alle Werte stammen aus Messung, Anbieter-Antworten oder dem Sperrbuch – Unbekanntes
// bleibt unbekannt.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

type Level = 'blocked' | 'critical' | 'warn' | 'ok' | 'unknown';
interface ModelState { key: string; providerId: string; name: string; level: Level; ratio: number | null; reason: string | null; until: string | null; resetAt: string | null; snapshots: ResourceSnapshot[]; requests: number; tokens: number; lastAt: string | null; quality: ResourceSnapshot['quality'] | null }

const LEVEL_ORDER: Record<Level, number> = { blocked: 0, critical: 1, warn: 2, ok: 3, unknown: 4 };
const LEVEL_LABEL: Record<Level, string> = { blocked: 'pausiert', critical: 'fast erschöpft', warn: 'knapp', ok: 'verfügbar', unknown: 'verfügbar' };
const clock = (iso: string, now: number) => new Date(iso).toLocaleString('de-DE', { hour: '2-digit', minute: '2-digit', ...(Date.parse(iso) - now > 20 * 3600_000 ? { weekday: 'short' } : {}) });

function useModelStates(snapshots: Record<string, ResourceSnapshot[]>, now: number): ModelState[] {
  const book = new HealthBook(providerHealth.value);
  const hidden = new Set(models.value.filter((model) => model.stale || !model.enabled).map((model) => model.id));
  const keys = new Set([...models.value.filter((model) => model.enabled && !model.stale).map((model) => model.id), ...usage.value.map((row) => `${row.providerId}::${row.model}`).filter((key) => !hidden.has(key))]);
  return [...keys].map((key) => {
    const model = models.value.find((item) => item.id === key);
    const providerId = model?.providerId ?? key.slice(0, key.indexOf('::'));
    const modelId = model?.modelId ?? key.slice(key.indexOf('::') + 2);
    const rows = usage.value.filter((row) => row.providerId === providerId && row.model === modelId);
    const list = snapshots[key] ?? [];
    const ratio = list.reduce<number | null>((max, snap) => (snap.ratio != null ? Math.max(max ?? 0, snap.ratio) : max), null);
    const health = book.entry(providerId, key, now);
    const usageBlock = rows.map((row) => row.blockedUntil).filter((value): value is string => Boolean(value && Date.parse(value) > now)).sort().at(-1) ?? null;
    const exhausted = list.find((snap) => snap.status === 'blocked' || snap.status === 'exhausted');
    const level: Level = health || usageBlock || exhausted ? 'blocked' : list.some((snap) => snap.status === 'critical') ? 'critical' : list.some((snap) => snap.status === 'warn') ? 'warn' : ratio != null ? 'ok' : 'unknown';
    const reason = health?.reason ?? (usageBlock ? 'Limit erreicht (HTTP 429)' : exhausted ? `${exhausted.label} erschöpft` : null);
    const until = health?.until ?? usageBlock ?? exhausted?.resetAt ?? null;
    const resetAt = list.map((snap) => snap.resetAt).filter((value): value is string => Boolean(value && Date.parse(value) > now)).sort()[0] ?? null;
    const worst = list.filter((snap) => snap.ratio != null).sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0))[0] ?? null;
    return {
      key, providerId, name: model?.label.split('/').pop() ?? modelId, level, ratio, reason, until, resetAt, snapshots: list,
      requests: rows.reduce((sum, row) => sum + row.requests, 0), tokens: rows.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0),
      lastAt: rows.map((row) => row.lastAt).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null, quality: worst?.quality ?? null,
    };
  }).sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || (b.ratio ?? -1) - (a.ratio ?? -1) || b.requests - a.requests || a.name.localeCompare(b.name));
}

/** Ringanzeige: Anteil genutzt (null = unbekannt). */
function Ring({ ratio, size = 56, label, center }: { ratio: number | null; size?: number; label: string; center?: string }) {
  const r = (size - 8) / 2; const c = 2 * Math.PI * r;
  const value = ratio == null ? 0 : Math.max(0, Math.min(1, ratio));
  const tone = ratio == null ? 'unknown' : value >= 0.9 ? 'critical' : value >= 0.8 ? 'warn' : 'ok';
  return (
    <svg class={`ring ring-${tone}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${label}: ${ratio == null ? 'unbekannt' : `${Math.round(value * 100)} % genutzt`}`}>
      <circle cx={size / 2} cy={size / 2} r={r} class="ring-track" />
      {ratio != null ? <circle cx={size / 2} cy={size / 2} r={r} class="ring-value" stroke-dasharray={`${c * value} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} /> : null}
      <text x="50%" y="50%" dominant-baseline="central" text-anchor="middle">{center ?? (ratio == null ? '?' : `${Math.round(value * 100)}%`)}</text>
    </svg>
  );
}

function StatusHero({ states, now }: { states: ModelState[]; now: number }) {
  const blocked = states.filter((state) => state.level === 'blocked');
  const tight = states.filter((state) => state.level === 'critical' || state.level === 'warn');
  const free = states.length - blocked.length;
  const next = blocked.map((state) => state.until).filter((value): value is string => Boolean(value)).sort()[0] ?? null;
  const tone = !states.length ? 'neutral' : free === 0 ? 'red' : blocked.length || tight.length ? 'amber' : 'green';
  const title = !states.length ? 'Noch keine Modelle eingerichtet' : free === 0 ? 'Gerade kann kein Modell arbeiten' : blocked.length ? `${free} von ${states.length} Modellen verfügbar` : tight.length ? 'Alles verfügbar – einige Limits werden knapp' : 'Alles verfügbar';
  return (
    <section class={`res-hero res-hero-${tone}`}>
      <div class="res-hero-main">
        <span class="res-hero-dot" aria-hidden="true" />
        <div>
          <h2>{title}</h2>
          <p>{next ? `Nächste Freigabe ${clock(next, now)} (${relTime(next, now)})` : blocked.length ? 'Freigabezeitpunkt vom Anbieter nicht bekannt' : 'Keine Sperren aktiv'}</p>
        </div>
      </div>
      <div class="res-counts">
        <div class="res-count ok"><strong>{free - tight.length}</strong><span>frei</span></div>
        <div class="res-count warn"><strong>{tight.length}</strong><span>knapp</span></div>
        <div class="res-count blocked"><strong>{blocked.length}</strong><span>pausiert</span></div>
      </div>
    </section>
  );
}

/** Zeitleiste der nächsten 24 Stunden: wann wird was wieder frei bzw. zurückgesetzt. */
function Timeline({ states, now }: { states: ModelState[]; now: number }) {
  const horizon = 24 * 3600_000;
  const events = new Map<string, { at: string; label: string; kind: 'release' | 'reset' }>();
  const book = new HealthBook(providerHealth.value);
  for (const state of states) {
    const providerWide = Boolean(book.entry(state.providerId, '__provider_only__', now));
    if (state.level === 'blocked' && state.until) {
      const id = providerWide ? `p:${state.providerId}:${state.until}` : `m:${state.key}`;
      events.set(id, { at: state.until, label: providerWide ? `${providers.value.find((item) => item.id === state.providerId)?.label ?? state.providerId}: alle Modelle` : state.name, kind: 'release' });
    } else if (state.resetAt && state.requests > 0) events.set(`r:${state.key}`, { at: state.resetAt, label: `${state.name} (Reset)`, kind: 'reset' });
  }
  const list = [...events.values()].filter((event) => Date.parse(event.at) - now <= horizon).sort((a, b) => a.at.localeCompare(b.at));
  const pos = (iso: string) => `${Math.max(0, Math.min(100, ((Date.parse(iso) - now) / horizon) * 100))}%`;
  const ticks = [0, 6, 12, 18, 24].map((hour) => ({ hour, label: hour === 0 ? 'jetzt' : new Date(now + hour * 3600_000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) }));
  return (
    <Card title="Nächste 24 Stunden">
      <div class="tl" aria-hidden={!list.length}>
        <div class="tl-track">{list.map((event) => <span key={event.at + event.label} class={`tl-dot tl-${event.kind}`} style={{ left: pos(event.at) }} title={`${clock(event.at, now)} · ${event.label}`} />)}</div>
        <div class="tl-ticks">{ticks.map((tick) => <span key={tick.hour} style={{ left: `${(tick.hour / 24) * 100}%` }}>{tick.label}</span>)}</div>
      </div>
      {list.length ? (
        <ul class="tl-list">{list.slice(0, 8).map((event) => <li key={event.at + event.label}><span class={`tl-dot tl-${event.kind} static`} /><strong>{clock(event.at, now)}</strong><span class="clamp1">{event.label}</span><small class="muted">{event.kind === 'release' ? 'wieder frei' : 'Kontingent zurückgesetzt'} · {relTime(event.at, now)}</small></li>)}</ul>
      ) : <p class="muted small">Keine Sperren oder bekannten Resets in den nächsten 24 Stunden. Viele Anbieter nennen keinen Reset-Zeitpunkt – Agentix erfindet keinen.</p>}
    </Card>
  );
}

function ModelBoard({ states, now }: { states: ModelState[]; now: number }) {
  const [filter, setFilter] = useState<'issues' | 'used' | 'all'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const issues = states.filter((state) => state.level !== 'ok' && state.level !== 'unknown');
  const list = filter === 'issues' ? issues : filter === 'used' ? states.filter((state) => state.requests > 0) : states;
  return (
    <Card title="Modelle" actions={<div class="seg" role="tablist">{([['issues', `Probleme ${issues.length}`], ['used', 'Heute genutzt'], ['all', `Alle ${states.length}`]] as const).map(([id, label]) => <button type="button" role="tab" aria-selected={filter === id} key={id} class={filter === id ? 'active' : ''} onClick={() => setFilter(id)}>{label}</button>)}</div>}>
      {!list.length ? <p class="muted small">{filter === 'issues' ? 'Keine Probleme – alle Modelle sind verfügbar.' : filter === 'used' ? 'Heute noch kein Modell genutzt.' : 'Noch keine Modelle.'}</p> : null}
      <div class="mboard">
        {list.map((state) => (
          <div key={state.key} class={`mrow lvl-${state.level} ${open === state.key ? 'open' : ''}`}>
            <button type="button" class="mrow-head" aria-expanded={open === state.key} onClick={() => setOpen(open === state.key ? null : state.key)}>
              <span class="mrow-dot" aria-hidden="true" />
              <span class="mrow-name"><strong class="clamp1">{state.name}</strong><small class="muted clamp1">{providers.value.find((item) => item.id === state.providerId)?.label ?? state.providerId}{state.requests ? ` · ${formatNumber(state.requests)} Anfr. heute` : ''}</small></span>
              <span class="mrow-bar">{state.ratio != null ? <><Meter ratio={state.ratio} label={state.name} /><small>{Math.round(state.ratio * 100)} %</small></> : <small class="muted">Limit unbekannt</small>}{state.quality ? <QualityBadge quality={state.quality} /> : null}</span>
              <span class="mrow-when">
                {state.level === 'blocked' ? <><strong>{state.until ? `bis ${clock(state.until, now)}` : 'pausiert'}</strong><small>{state.until ? relTime(state.until, now) : 'Zeitpunkt unbekannt'}</small></>
                  : state.resetAt ? <><strong>{LEVEL_LABEL[state.level]}</strong><small>Reset {relTime(state.resetAt, now)}</small></>
                  : <><strong>{LEVEL_LABEL[state.level]}</strong><small>{state.lastAt ? `zuletzt ${relTime(state.lastAt, now)}` : 'heute ungenutzt'}</small></>}
              </span>
              <Icon name="chevron" size={14} />
            </button>
            {state.reason ? <p class="mrow-reason"><Icon name="alert" size={13} /> {state.reason}</p> : null}
            {open === state.key ? (
              <div class="mrow-detail">
                <small class="muted">{formatNumber(state.tokens)} Tokens heute{state.lastAt ? ` · zuletzt ${relTime(state.lastAt, now)}` : ''}</small>
                {state.snapshots.length ? <div class="snap-grid">{state.snapshots.map((snap) => <SnapshotRow key={snap.resourceId} snapshot={snap} now={now} />)}</div> : <p class="muted small">Keine Kontingentdaten – der Anbieter meldet keine Limits und es wurde noch nicht gemessen (unbekannt).</p>}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </Card>
  );
}

function ProviderTiles({ states, now }: { states: ModelState[]; now: number }) {
  const [account, setAccount] = useState<string | null>(null);
  useEffect(() => {
    const key = secrets.value?.OPENROUTER_API_KEY;
    if (key && providers.value.some((provider) => provider.templateId === 'openrouter')) void openRouterKeyStatus(key).then((data) => setAccount(`${data.isFreeTier ? 'Free-Tier' : 'Guthaben gekauft'} · Verbrauch ${data.usage ?? 'unbekannt'} $`), (error) => setAccount(`nicht abrufbar: ${errorMessage(error)}`));
  }, [secrets.value?.OPENROUTER_API_KEY]);
  if (!providers.value.length) return <Empty icon="cloud" title="Keine Anbieter eingerichtet">Unter Einrichtung → KI-Provider kostenlose Anbieter hinzufügen.</Empty>;
  const book = new HealthBook(providerHealth.value);
  return (
    <div class="ptiles">
      {providers.value.map((provider) => {
        const template = providerTemplate(provider.templateId);
        const own = states.filter((state) => state.providerId === provider.id);
        const providerBlock = book.entry(provider.id, '__provider_only__', now);
        const blocked = own.filter((state) => state.level === 'blocked').length;
        const ratio = own.reduce<number | null>((max, state) => (state.ratio != null ? Math.max(max ?? 0, state.ratio) : max), null);
        const requests = own.reduce((sum, state) => sum + state.requests, 0);
        const tokens = own.reduce((sum, state) => sum + state.tokens, 0);
        const dayLimit = template?.limits.find((limit) => limit.window === 'day' && limit.metric === 'requests');
        const status = !provider.enabled ? { tone: 'neutral' as const, text: 'deaktiviert' } : providerBlock ? { tone: 'red' as const, text: `pausiert bis ${clock(providerBlock.until!, now)}` } : blocked && blocked === own.length ? { tone: 'red' as const, text: 'alle pausiert' } : blocked ? { tone: 'amber' as const, text: `${blocked} pausiert` } : { tone: 'green' as const, text: 'bereit' };
        return (
          <div key={provider.id} class="ptile">
            <div class="ptile-head"><strong class="clamp1">{provider.label}</strong><Pill tone={status.tone} dot>{status.text}</Pill></div>
            <div class="ptile-body">
              <Ring ratio={dayLimit && typeof dayLimit.value === 'number' ? requests / dayLimit.value : ratio} label={provider.label} />
              <div class="ptile-facts">
                <span><strong>{formatNumber(requests)}</strong>{dayLimit ? ` / ${formatNumber(Number(dayLimit.value))}` : ''} Anfragen heute <QualityBadge quality="DIRECTLY_MEASURED" /></span>
                <span><strong>{formatNumber(tokens)}</strong> Tokens</span>
                <span class="muted">{template?.dailyResetTimeZone ? `Tagesreset 00:00 ${template.dailyResetTimeZone === 'UTC' ? 'UTC' : 'Pacific'}` : 'Reset nicht dokumentiert'}</span>
              </div>
            </div>
            {providerBlock ? <p class="mrow-reason"><Icon name="alert" size={13} /> {providerBlock.reason}</p> : null}
            <details class="ptile-more"><summary>Details</summary>
              <dl class="kv small">
                <dt>Kostenmodell</dt><dd>{template?.defaultCostClass === 'paid' ? 'kostenpflichtig (blockiert)' : template?.freeTierSummary}</dd>
                <dt>Dokumentierte Limits</dt><dd>{template?.limits.length ? template.limits.map((limit) => `${limit.value} ${limit.metric === 'requests' ? 'Anfr.' : 'Tok.'}/${limit.window === 'day' ? 'Tag' : limit.window === 'minute' ? 'Min.' : 'Anfrage'}${limit.tier ? ` (${limit.tier})` : ''}`).join(' · ') : 'unbekannt'}</dd>
                <dt>Modelle</dt><dd>{own.length} ({blocked} pausiert)</dd>
                {provider.templateId === 'openrouter' && account ? <><dt>Konto</dt><dd>{account} <QualityBadge quality="PROVIDER_CONFIRMED" /></dd></> : null}
                {template?.limitsVerifiedAt ? <><dt>Datenstand</dt><dd>{template.limitsVerifiedAt}</dd></> : null}
              </dl>
            </details>
          </div>
        );
      })}
    </div>
  );
}

export function ResourcesView() {
  const now = useNow(5000);
  const snapshots = useModelSnapshots();
  const states = useModelStates(snapshots, now);
  const settings = effectiveSettings.value;
  const thresholds = settings.resourceProtection.thresholds;
  const activeRuns = runs.value.filter((run) => !run.chatRelay && ['running', 'waiting', 'ready'].includes(run.status));
  const onlineWorkers = workers.value.filter((worker) => worker.status !== 'offline' && now - Date.parse(worker.heartbeatAt) < 5 * 60_000);
  const runtimeBudget = settings.workerBudget.maxRuntimeMinPerDay * 60_000;
  const platform = [
    { label: 'Firestore-Schreibvorgänge', ratio: quota.value ? quota.value.writes / 20_000 : null, value: quota.value ? `${formatNumber(quota.value.writes)} / 20.000` : 'unbekannt', note: 'Worker heute · Reset 00:00 Pacific' },
    { label: 'Firestore-Lesevorgänge', ratio: quota.value ? quota.value.reads / 50_000 : null, value: quota.value ? `${formatNumber(quota.value.reads)} / 50.000` : 'unbekannt', note: 'Worker heute · Reset 00:00 Pacific' },
    { label: 'Worker-Laufzeit', ratio: workerRuntimeToday.value != null ? workerRuntimeToday.value / runtimeBudget : null, value: workerRuntimeToday.value != null ? `${formatDuration(workerRuntimeToday.value)} / ${formatDuration(runtimeBudget)}` : 'unbekannt', note: 'eigenes Tagesbudget' },
    { label: 'GitHub Actions', ratio: null, value: settings.github?.private ? '2.000 min/Monat' : settings.github ? 'öffentlich: kostenlos' : 'kein Repository', note: 'Restminuten nicht abrufbar' },
  ];
  return (
    <div class="content resources">
      <PageHeader title="Ressourcen">Wer gerade arbeiten kann, was limitiert ist und wann es wieder frei wird.</PageHeader>
      <StatusHero states={states} now={now} />
      <ModelBoard states={states} now={now} />
      <Timeline states={states} now={now} />
      <Card title="Anbieter"><ProviderTiles states={states} now={now} /></Card>
      <Card title="Plattform (kostenlose Kontingente)">
        <div class="pgrid">{platform.map((item) => <div class="pcell" key={item.label}><Ring ratio={item.ratio} label={item.label} size={48} /><div><strong>{item.label}</strong><span>{item.value} {item.ratio != null ? <QualityBadge quality="DIRECTLY_MEASURED" /> : null}</span><small class="muted">{item.note}</small></div></div>)}</div>
      </Card>
      <details class="res-more card">
        <summary><strong>Worker ({onlineWorkers.length} online)</strong><Icon name="chevron" size={14} /></summary>
        {workers.value.length ? workers.value.slice(0, 8).map((worker) => {
          const snaps = workerSnapshots(worker, now, thresholds);
          const online = worker.status !== 'offline' && now - Date.parse(worker.heartbeatAt) < 5 * 60_000;
          const session = snaps.find((snap) => snap.type === 'worker-session');
          return (
            <div key={worker.id} class="worker-row">
              <div class="row-between"><div><strong>{worker.label}</strong><small class="muted"> · Start {relTime(worker.startedAt, now)}</small></div><Pill tone={online ? 'green' : 'neutral'} dot>{online ? (worker.status === 'stopping' ? 'beendet sich' : 'online') : 'offline'}</Pill></div>
              {online && session ? <div class="row-gap small"><span>{session.remaining != null ? `noch ${formatDuration(session.remaining)}` : 'Laufzeitgrenze UNKNOWN'}</span>{session.ratio != null ? <Meter ratio={session.ratio} /> : null}</div> : null}
              {online ? <div class="snap-grid">{snaps.filter((snap) => snap.type !== 'worker-session').map((snap) => <div key={snap.resourceId} class="snap"><div class="snap-top"><span>{snap.label}</span><QualityBadge quality={snap.quality} /></div><strong>{snap.type === 'gpu' ? snap.source : snap.type === 'cpu' ? `${snap.used?.toFixed(2)} Last / ${snap.limit} Kerne` : `${formatBytes(snap.remaining)} frei / ${formatBytes(snap.limit)}`}</strong>{snap.ratio != null ? <Meter ratio={snap.ratio} /> : null}</div>)}</div> : null}
              {worker.links.runUrl ? <a class="link small" href={worker.links.runUrl} target="_blank" rel="noopener noreferrer">Lauf öffnen <Icon name="external" size={12} /></a> : null}
            </div>
          );
        }) : <p class="muted small">Noch kein Worker gestartet.</p>}
      </details>
      <details class="res-more card">
        <summary><strong>Auftragsprognose ({activeRuns.length} aktiv)</strong><Icon name="chevron" size={14} /></summary>
        {activeRuns.length ? activeRuns.slice(0, 4).map((run) => <RunForecast key={run.id} runId={run.id} now={now} />) : <p class="muted small">Keine aktiven Aufträge.</p>}
      </details>
    </div>
  );
}
