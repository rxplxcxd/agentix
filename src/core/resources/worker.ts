import type { ResourceThresholds, WorkerRecord } from '../types';
import { formatDuration } from '../util';
import { ageQuality, statusForRatio, type ResourceSnapshot } from './model';

/** Dokumentierte Grenzen der Ausführungsumgebungen (Recherchestand siehe COST_MATRIX.md). */
export const WORKER_ENVIRONMENTS = {
  'github-actions': {
    label: 'GitHub Actions (GitHub-hosted, ubuntu-latest)',
    maxSessionMs: 6 * 3_600_000,
    source: 'GitHub Docs – Actions limits: max. 6 h Ausführungszeit pro Job (Stand 30.11.2026)',
    sourceUrl: 'https://docs.github.com/en/actions/reference/limits',
    gpu: false,
  },
  local: { label: 'Lokaler PC-Worker (optional)', maxSessionMs: null, source: 'keine Anbietergrenze', sourceUrl: null, gpu: null },
  'self-hosted': { label: 'Self-hosted Runner', maxSessionMs: null, source: 'eigene Hardware', sourceUrl: null, gpu: null },
  browser: { label: 'Browser-Sitzung', maxSessionMs: null, source: 'solange der Tab offen ist', sourceUrl: null, gpu: null },
} as const;

export function workerSnapshots(worker: WorkerRecord, now: number, thresholds: ResourceThresholds): ResourceSnapshot[] {
  const result: ResourceSnapshot[] = [];
  const online = worker.status !== 'offline' && now - Date.parse(worker.heartbeatAt) < 5 * 60_000;
  const base = { providerId: worker.kind, account: null, subject: worker.id, reserved: 0, resetTimeZone: null } as const;
  const elapsed = now - Date.parse(worker.startedAt);
  if (worker.session.maxMs != null) {
    const planned = worker.session.plannedStopAt ? Date.parse(worker.session.plannedStopAt) : Date.parse(worker.startedAt) + worker.session.maxMs;
    const remaining = online ? Math.max(0, planned - now) : 0;
    const ratio = elapsed / (planned - Date.parse(worker.startedAt));
    result.push({ ...base, resourceId: `${worker.id}:session`, type: 'worker-session', label: 'Sitzungslaufzeit', limit: worker.session.maxMs, used: elapsed, remaining, period: 'session', resetAt: new Date(planned).toISOString(), resetKind: 'session-end', resetReliability: worker.session.source === 'documentation' ? 'LOCALLY_ESTIMATED' : 'DIRECTLY_MEASURED', updatedAt: worker.heartbeatAt, source: `${worker.session.source === 'documentation' ? 'Grenze laut Anbieter-Dokumentation' : 'konfigurierte Grenze'}; Laufzeit seit Jobstart gemessen (geplanter Stopp ${formatDuration(planned - Date.parse(worker.startedAt))} nach Start)`, quality: online ? 'DIRECTLY_MEASURED' : 'STALE', forecast: null, status: online ? statusForRatio(ratio, thresholds) : 'unknown', ratio });
  } else {
    result.push({ ...base, resourceId: `${worker.id}:session`, type: 'worker-session', label: 'Sitzungslaufzeit', limit: null, used: elapsed, remaining: null, period: 'session', resetAt: null, resetKind: 'unknown', resetReliability: 'UNKNOWN', updatedAt: worker.heartbeatAt, source: 'Keine Sitzungsgrenze bekannt', quality: 'UNKNOWN', forecast: null, status: 'unknown', ratio: null });
  }
  const metrics = worker.metrics;
  if (metrics) {
    const quality = ageQuality('DIRECTLY_MEASURED', metrics.measuredAt, now, 5 * 60_000);
    if (metrics.memTotal != null && metrics.memFree != null) {
      const used = metrics.memTotal - metrics.memFree; const ratio = used / metrics.memTotal;
      result.push({ ...base, resourceId: `${worker.id}:ram`, type: 'ram', label: 'RAM', limit: metrics.memTotal, used, remaining: metrics.memFree, period: 'instant', resetAt: null, resetKind: 'unknown', resetReliability: 'UNKNOWN', updatedAt: metrics.measuredAt, source: 'os.totalmem/os.freemem im Worker', quality, forecast: null, status: statusForRatio(ratio, thresholds), ratio });
    }
    if (metrics.diskTotal != null && metrics.diskFree != null) {
      const used = metrics.diskTotal - metrics.diskFree; const ratio = used / metrics.diskTotal;
      result.push({ ...base, resourceId: `${worker.id}:disk`, type: 'disk', label: 'Speicherplatz', limit: metrics.diskTotal, used, remaining: metrics.diskFree, period: 'instant', resetAt: null, resetKind: 'unknown', resetReliability: 'UNKNOWN', updatedAt: metrics.measuredAt, source: 'fs.statfs im Arbeitsverzeichnis', quality, forecast: null, status: statusForRatio(ratio, thresholds), ratio });
    }
    if (metrics.cpuCount != null && metrics.loadAvg1 != null) {
      const ratio = metrics.loadAvg1 / metrics.cpuCount;
      result.push({ ...base, resourceId: `${worker.id}:cpu`, type: 'cpu', label: 'CPU-Last (1 min)', limit: metrics.cpuCount, used: metrics.loadAvg1, remaining: Math.max(0, metrics.cpuCount - metrics.loadAvg1), period: 'instant', resetAt: null, resetKind: 'unknown', resetReliability: 'UNKNOWN', updatedAt: metrics.measuredAt, source: 'os.loadavg im Worker', quality, forecast: null, status: ratio > 1.5 ? 'warn' : 'ok', ratio: Math.min(ratio, 1) });
    }
    result.push({ ...base, resourceId: `${worker.id}:gpu`, type: 'gpu', label: 'GPU', limit: null, used: null, remaining: null, period: 'instant', resetAt: null, resetKind: 'unknown', resetReliability: 'UNKNOWN', updatedAt: metrics.measuredAt, source: metrics.gpu ? `erkannt: ${metrics.gpu}` : 'keine GPU erkannt (nvidia-smi nicht vorhanden)', quality: metrics.gpu ? quality : 'UNKNOWN', forecast: null, status: 'unknown', ratio: null });
  }
  return result;
}
