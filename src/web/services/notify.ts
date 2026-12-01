import { effect } from '@preact/signals';
import type { Run } from '../../core/types';
import { effectiveSettings, runs, toast } from '../state';

/** Ereignisse, über die Agentix informiert (nur echte Zustandswechsel aus Firestore). */
function changes(previous: Map<string, Run>, current: Run[]) {
  const out: Array<{ run: Run; title: string; body: string; tone: 'success' | 'error' | 'info' }> = [];
  for (const run of current) {
    const before = previous.get(run.id);
    if (!before) continue;
    if (before.status !== 'completed' && run.status === 'completed') out.push({ run, title: 'Auftrag fertig', body: run.title, tone: 'success' });
    else if (before.status !== 'failed' && run.status === 'failed') out.push({ run, title: 'Auftrag fehlgeschlagen', body: `${run.title}: ${run.error ?? ''}`.slice(0, 180), tone: 'error' });
    if (!before.pendingApproval && run.pendingApproval) out.push({ run, title: 'Freigabe nötig', body: `${run.title}: ${run.pendingApproval.reason}`.slice(0, 180), tone: 'info' });
    if (!before.pendingModelSwitch && run.pendingModelSwitch) out.push({ run, title: 'Modellauswahl nötig', body: `${run.title}: ${run.pendingModelSwitch.reason}`.slice(0, 180), tone: 'info' });
  }
  return out;
}

async function systemNotify(title: string, body: string, tag: string) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) await registration.showNotification(`Agentix – ${title}`, { body, tag, icon: `${import.meta.env.BASE_URL}icons/icon-192.png` });
    else new Notification(`Agentix – ${title}`, { body, tag });
  } catch { /* nicht unterstützt */ }
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.requestPermission();
}

/** Startet die Beobachtung der Aufträge (einmal beim App-Start). */
export function startNotifications() {
  let previous: Map<string, Run> | null = null;
  return effect(() => {
    const current = runs.value.filter((run) => !run.chatRelay);
    const prefs = effectiveSettings.value.notifications ?? { enabled: true, system: false };
    if (previous && prefs.enabled) {
      for (const change of changes(previous, current)) {
        toast(`${change.title}: ${change.body}`, change.tone);
        if (prefs.system && document.visibilityState === 'hidden') void systemNotify(change.title, change.body, `${change.run.id}:${change.title}`);
      }
    }
    previous = new Map(current.map((run) => [run.id, run]));
  });
}
