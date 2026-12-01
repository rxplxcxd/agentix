import type { AgentEvent } from '../src/core/types';

/**
 * Verständliche Fortschrittsmeldungen im Chat – ausschließlich aus echten Ereignissen des Auftrags (dieselbe Quelle wie
 * das Aktivitätsprotokoll). Technische Einzelheiten bleiben im Protokoll; in den Chat kommen nur Phasen:
 * Start, Plan, Schrittwechsel, eigene Statusmeldungen des Agenten, Modellwechsel samt Grund, Fehler, Pausen.
 *
 * Drosselung gegen Spam: Wichtiges (Start, Plan, Wechsel, Fehler, Pause) spätestens nach ~3 s; Normales gebündelt
 * höchstens alle 75 s; nach 6 min ohne Chatmeldung ein Zwischenstand aus der zuletzt tatsächlich gemeldeten Aktivität.
 */
export interface ReporterOptions {
  write: (text: string, meta: { eventSeqs: number[]; important: boolean }) => Promise<void>;
  now?: () => number;
  normalIntervalMs?: number;
  importantDelayMs?: number;
  silenceMs?: number;
}

interface Pending { text: string; seq: number; important: boolean }

export class ChatReporter {
  private pending: Pending[] = [];
  private lastSentAt = 0;
  private lastActivity: string | null = null;
  private sent = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stepIndex = 0;
  private planSize = 0;
  private started = false;
  private flushing: Promise<void> = Promise.resolve();
  private readonly now: () => number;

  constructor(private options: ReporterOptions) { this.now = options.now ?? (() => Date.now()); }

  observe(event: AgentEvent) {
    const item = this.translate(event);
    if (event.kind === 'status' && event.agentId === 'main') this.lastActivity = event.title;
    if (item) this.enqueue({ ...item, seq: event.seq });
    else if (this.started && this.lastActivity && this.now() - this.lastSentAt > (this.options.silenceMs ?? 6 * 60_000) && event.status !== 'started') {
      this.enqueue({ text: `Zwischenstand: ${this.lastActivity}`, seq: event.seq, important: false });
    }
  }

  private translate(event: AgentEvent): { text: string; important: boolean } | null {
    const main = event.agentId === 'main';
    switch (event.kind) {
      case 'worker':
        if (this.started) return null;
        this.started = true;
        return { text: /übernimmt/.test(event.title) ? 'Ich setze den Auftrag fort – der bisherige Stand ist gesichert.' : 'Ich habe den Auftrag übernommen und lege los.', important: true };
      case 'plan': {
        const steps = (event.detail ?? '').split('\n').filter((line) => /^\d+\./.test(line.trim()));
        this.planSize = steps.length || this.planSize;
        return { text: steps.length ? `Mein Plan (${steps.length} ${steps.length === 1 ? 'Schritt' : 'Schritte'}):\n${steps.slice(0, 12).join('\n')}${steps.length > 12 ? `\n… und ${steps.length - 12} weitere` : ''}` : event.title, important: true };
      }
      case 'task':
        if (!main) return null;
        if (event.status === 'started') { this.stepIndex += 1; return { text: `${this.planSize ? `Schritt ${Math.min(this.stepIndex, this.planSize)}/${this.planSize}: ` : ''}${event.title.replace(/^Aufgabe begonnen: /, '')}`, important: false }; }
        if (event.status === 'error') return { text: `${event.title}${event.detail ? ` – ${event.detail.slice(0, 200)}` : ''}. Ich prüfe, wie es weitergeht.`, important: true };
        return null;
      case 'status':
        if (event.data?.source === 'agent' && main) return { text: event.title, important: false };
        if (event.data?.source === 'interrupt') return { text: `${event.title}${event.detail ? `\n${event.detail.slice(0, 400)}` : ''}`, important: true };
        return null;
      case 'model':
        if (event.status === 'warning' && event.data?.failure) return { text: `${event.title}${event.data.userAction ? ` ${String(event.data.userAction)}` : ''}`, important: true };
        if (/^Modellwechsel:|derzeit ohne verfügbares Modell/.test(event.title)) return { text: event.title, important: true };
        if (/^Modell gewählt:/.test(event.title) && main) return { text: `Ich arbeite mit ${event.title.replace(/^Modell gewählt: /, '')}.`, important: false };
        return null;
      case 'handoff':
        if (event.status === 'warning' || /^Modellwechsel abgeschlossen|übernimmt/.test(event.title)) return { text: event.title, important: true };
        return null;
      case 'error':
        return { text: event.title, important: true };
      case 'approval':
        return event.status === 'started' || event.status === 'warning' ? { text: `${event.title} – bitte in der Auftragskarte freigeben oder ablehnen.`, important: true } : null;
      default:
        return null;
    }
  }

  private enqueue(item: Pending) {
    const key = item.text.trim();
    if (!key || this.sent.has(key) || this.pending.some((entry) => entry.text === item.text)) return;
    this.pending.push(item);
    const wait = item.important ? (this.options.importantDelayMs ?? 3000) : Math.max(this.options.importantDelayMs ?? 3000, (this.options.normalIntervalMs ?? 75_000) - (this.now() - this.lastSentAt));
    if (this.timer && !item.important) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, wait);
  }

  /** Gebündelt senden (eine Chatnachricht pro Flush). */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      if (!this.pending.length) return;
      const batch = this.pending.splice(0);
      for (const item of batch) this.sent.add(item.text.trim());
      this.lastSentAt = this.now();
      await this.options.write(batch.map((item) => item.text).join('\n\n'), { eventSeqs: batch.map((item) => item.seq), important: batch.some((item) => item.important) }).catch(() => undefined);
    });
    return this.flushing;
  }

  async close() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } await this.flush(); }
}
