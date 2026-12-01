import type { ModeId } from './types';

export type Schedule =
  | { kind: 'interval'; hours: number }
  | { kind: 'daily'; time: string; timeZone: string }
  | { kind: 'weekly'; weekday: number; time: string; timeZone: string }; // weekday 0=So … 6=Sa

export interface Automation {
  id: string; title: string; prompt: string; modes: ModeId[]; projectId: string | null;
  schedule: Schedule; enabled: boolean; nextRunAt: string | null; lastRunAt: string | null; lastRunId: string | null;
  createdAt: string; updatedAt: string;
}

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { weekday, time: `${get('hour').replace('24', '00')}:${get('minute')}` };
}

/** Nächster Ausführungszeitpunkt nach `from` (minutengenau, zeitzonenbewusst inkl. Sommerzeit). */
export function nextOccurrence(schedule: Schedule, from: Date): Date {
  if (schedule.kind === 'interval') return new Date(from.getTime() + Math.max(1, schedule.hours) * 3_600_000);
  const start = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000;
  for (let minute = 0; minute < 8 * 24 * 60 + 120; minute += 1) {
    const candidate = new Date(start + minute * 60_000);
    const local = localParts(candidate, schedule.timeZone);
    if (local.time !== schedule.time) continue;
    if (schedule.kind === 'weekly' && local.weekday !== schedule.weekday) continue;
    return candidate;
  }
  throw new Error('Kein gültiger Zeitpunkt für den Zeitplan gefunden.');
}

export function describeSchedule(schedule: Schedule) {
  if (schedule.kind === 'interval') return `alle ${schedule.hours} h`;
  if (schedule.kind === 'daily') return `täglich ${schedule.time} (${schedule.timeZone})`;
  return `${['sonntags', 'montags', 'dienstags', 'mittwochs', 'donnerstags', 'freitags', 'samstags'][schedule.weekday]} ${schedule.time} (${schedule.timeZone})`;
}

/** Fälligkeitsfenster-Schlüssel, damit ein Lauf pro Termin nur einmal angelegt wird (idempotent). */
export function occurrenceKey(automationId: string, dueAt: string) { return `auto_${automationId.replace(/[^\w]/g, '').slice(-16)}_${dueAt.replace(/[^0-9]/g, '').slice(0, 12)}`; }
